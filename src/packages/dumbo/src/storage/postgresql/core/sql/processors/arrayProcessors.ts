import type { SQLIn, SQLJSONField } from '../../../../../core';
import {
  DataError,
  JSONBToken,
  JSONToken,
  NotRegisteredError,
  processSQLToken,
  SQLArray,
  SQLIdentifier,
  SQLJSONElement,
  SQLJSONList,
  SQLProcessor,
  TextToken,
  VarcharToken,
  type SQLProcessorContext,
} from '../../../../../core';

export const PostgreSQLArrayProcessor: SQLProcessor<SQLArray> = SQLProcessor({
  canHandle: 'SQL_ARRAY',
  handle: (
    token: SQLArray,
    { builder, mapper, serializer }: SQLProcessorContext,
  ) => {
    if (token.value.length === 0) {
      throw new DataError(
        "Empty arrays are not supported. If you're using it with SELECT IN statement Use SQL.in(column, array) helper instead.",
      );
    }
    const mappedValue = mapper.mapValue(token.value, serializer) as unknown[];

    if (token.mode === 'params') {
      builder.addParams(mappedValue);
    } else {
      builder.addParam(mappedValue);
    }
  },
});

const isJSONColumn = (column: SQLJSONField | SQLJSONElement): boolean =>
  SQLJSONElement.check(column) ||
  JSONToken.check(column.type) ||
  JSONBToken.check(column.type);

const isTextColumn = (column: SQLJSONField): boolean =>
  column.type === undefined ||
  TextToken.check(column.type) ||
  VarcharToken.check(column.type);

const jsonMembership = (
  values: SQLArray,
  column: SQLJSONField | SQLJSONElement,
  context: SQLProcessorContext,
): void => {
  const { builder, serializer } = context;
  processSQLToken(column, context);
  builder.addSQL(' = ANY (');
  if (isJSONColumn(column)) {
    builder.addParam(values.value.map((value) => serializer.serialize(value)));
    builder.addSQL('::jsonb[])');
    return;
  }
  const field = column as SQLJSONField;
  builder.addParam(values.value);
  if (isTextColumn(field)) {
    builder.addSQL('::text[])');
    return;
  }
  builder.addSQL('::');
  processSQLToken(field.type!, context);
  builder.addSQL('[])');
};

export const PostgreSQLExpandSQLInProcessor: SQLProcessor<SQLIn> = SQLProcessor(
  {
    canHandle: 'SQL_IN',
    handle: (token: SQLIn, context: SQLProcessorContext) => {
      const { builder, mapper, processorsRegistry } = context;
      const { values: inValues, column, mode } = token;

      if (SQLJSONList.check(inValues)) {
        if (SQLIdentifier.check(column))
          builder.addSQL(
            mapper.mapValue(column.value, context.serializer) as string,
          );
        else processSQLToken(column, context);
        builder.addSQL(` = ANY (${inValues.alias}.${inValues.column})`);
        return;
      }

      if (!SQLArray.check(inValues))
        throw new DataError(
          'IN values must be an array or a JSON list built by Dumbo',
        );

      if (inValues.value.length === 0) {
        builder.addParam(mapper.mapValue(false, context.serializer));
        return;
      }

      if (!SQLIdentifier.check(column)) {
        jsonMembership(inValues, column, context);
        return;
      }

      builder.addSQL(
        mapper.mapValue(column.value, context.serializer) as string,
      );
      const arrayProcessor = processorsRegistry.get(SQLArray.type);

      if (!arrayProcessor) {
        throw new NotRegisteredError(
          'No sql processor registered for an array. Cannot expand IN statement',
        );
      }

      if (mode === 'params') {
        builder.addSQL(` IN (`);
        const expandedArray = { ...inValues, mode: 'params' as const };
        arrayProcessor.handle(expandedArray, context);
        builder.addSQL(`)`);
      } else {
        builder.addSQL(` = ANY (`);
        arrayProcessor.handle(inValues, context);
        builder.addSQL(`)`);
      }
    },
  },
);
