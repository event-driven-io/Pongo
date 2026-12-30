import {
  DataError,
  JSONBToken,
  JSONToken,
  processSQLToken,
  SQLArray,
  SQLIdentifier,
  SQLJSONElement,
  SQLJSONField,
  SQLProcessor,
  type SQLIn,
} from '../../../../core';

const holdsObject = (item: unknown): boolean =>
  Array.isArray(item)
    ? item.some(holdsObject)
    : typeof item === 'object' && item !== null && !(item instanceof Date);

export const DuckDBArrayProcessor: SQLProcessor<SQLArray> = SQLProcessor({
  canHandle: 'SQL_ARRAY',
  handle: ({ value, mode }, { builder, mapper, serializer }) => {
    if (mode === 'params') {
      builder.addParams(mapper.mapValue(value, serializer) as unknown[]);
      return;
    }

    if (value.some(holdsObject)) {
      builder.addSQL('CAST(');
      builder.addParam(value.map((item) => serializer.serialize(item ?? null)));
      builder.addSQL(' AS JSON[])');
      return;
    }

    builder.addParam(mapper.mapValue(value, serializer));
  },
});

const isJSONColumn = (
  column: SQLIn['column'],
): column is SQLJSONField | SQLJSONElement =>
  SQLJSONElement.check(column) ||
  (SQLJSONField.check(column) &&
    (JSONToken.check(column.type) || JSONBToken.check(column.type)));

export const DuckDBInProcessor: SQLProcessor<SQLIn> = SQLProcessor({
  canHandle: 'SQL_IN',
  handle: ({ column, values, mode: requestedMode }, context) => {
    const { builder, mapper, serializer } = context;

    if (!SQLArray.check(values))
      throw new DataError('IN values must be an array on DuckDB');

    if (values.value.length === 0) {
      builder.addParam(false);
      return;
    }

    if (isJSONColumn(column)) {
      processSQLToken(column, context);
      builder.addSQL(' = ANY (CAST(');
      builder.addParam(
        values.value.map((value) => serializer.serialize(value)),
      );
      builder.addSQL(' AS JSON[]))');
      return;
    }

    const items = mapper.mapValue(values.value, serializer) as unknown[];
    const mode =
      requestedMode ??
      (items.some((item) => typeof item === 'string') ? 'params' : 'native');

    if (SQLIdentifier.check(column))
      builder.addSQL(mapper.mapValue(column, serializer) as string);
    else processSQLToken(column, context);

    builder.addSQL(mode === 'params' ? ' IN (' : ' = ANY (');
    processSQLToken(SQLArray.from({ value: values.value, mode }), context);
    builder.addSQL(')');
  },
});
