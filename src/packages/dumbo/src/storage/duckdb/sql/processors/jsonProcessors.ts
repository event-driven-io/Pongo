import {
  DataError,
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQL,
  SQLJSONField,
  SQLJSONKnownArray,
  SQLPlain,
  SQLProcessor,
  SQLToken,
  type JSONValueTypeName,
  type SQLCollation,
  type SQLJSONAppend,
  type SQLJSONArrayLength,
  type SQLJSONAsArray,
  type SQLJSONCoalesce,
  type SQLJSONElement,
  type SQLJSONElements,
  type SQLJSONIncrement,
  type SQLJSONIsType,
  type SQLJSONMayBeArray,
  type SQLJSONMerge,
  type SQLJSONObject,
  type SQLJSONOf,
  type SQLJSONPadArray,
  type SQLJSONRemove,
  type SQLJSONReplace,
  type SQLJSONSet,
  type SQLJSONTarget,
  type SQLJSONText,
  type SQLJSONValue,
  type SQLJSONWithout,
  type SQLProcessorContext,
} from '../../../../core';
import { jsonArrayPadLength } from '../../../../core/sql/jsonPathLimits';

const literal = (value: string): string => SQL.literal(value).value;

const pointer = (path: readonly string[]): string =>
  literal(
    SQL.json
      .pathParts(path)
      .map((part) => `/${part.replaceAll('~', '~0').replaceAll('/', '~1')}`)
      .join(''),
  );

const addFieldCall = (
  name: string,
  { source, path }: SQLJSONField,
  context: SQLProcessorContext,
): void => {
  context.builder.addSQL(`${name}(`);
  processSQL(source, context);
  context.builder.addSQL(`, ${pointer(path)})`);
};

const addJSON = (
  value:
    SQLJSONValue | SQLJSONTarget | SQLJSONOf | SQLJSONAppend | SQLJSONAsArray,
  context: SQLProcessorContext,
): void => {
  if (isTokenizedSQL(value)) processSQL(value, context);
  else if (SQLJSONField.check(value))
    addFieldCall('json_extract', value, context);
  else processSQLToken(value, context);
};

const addJSONArgument = (
  value: unknown,
  context: SQLProcessorContext,
): void => {
  if (isTokenizedSQL(value) || SQLToken.check(value)) {
    addJSON(value as SQLJSONValue, context);
    return;
  }
  context.builder.addSQL('CAST(');
  context.builder.addParam(context.serializer.serialize(value));
  context.builder.addSQL(' AS JSON)');
};

const addJSONArgumentOrNull = (
  value: unknown,
  context: SQLProcessorContext,
): void => {
  context.builder.addSQL('COALESCE(');
  addJSONArgument(value, context);
  context.builder.addSQL(", 'null'::JSON)");
};

const wholeNumbers = ['UBIGINT', 'BIGINT', 'UHUGEINT', 'HUGEINT'];

const typeNames: Record<JSONValueTypeName, string[]> = {
  'value_type:json:object': ['OBJECT'],
  'value_type:json:array': ['ARRAY'],
  'value_type:json:string': ['VARCHAR'],
  'value_type:json:number': [
    'UBIGINT',
    'BIGINT',
    'UHUGEINT',
    'HUGEINT',
    'DOUBLE',
    'DECIMAL',
  ],
  'value_type:json:boolean': ['BOOLEAN'],
  'value_type:json:null': ['NULL'],
};

const addType = (value: SQLJSONValue, context: SQLProcessorContext): void => {
  if (SQLJSONField.check(value)) {
    addFieldCall('json_type', value, context);
    return;
  }
  context.builder.addSQL('json_type(');
  addJSON(value, context);
  context.builder.addSQL(')');
};

const addIsOneOf = (
  value: SQLJSONValue,
  names: string[],
  context: SQLProcessorContext,
): void => {
  addType(value, context);
  context.builder.addSQL(` IN (${names.map(literal).join(', ')})`);
};

const addIsArray = (value: SQLJSONValue, context: SQLProcessorContext): void =>
  addIsOneOf(value, typeNames['value_type:json:array'], context);

const addIsMissing = (
  value: SQLJSONValue,
  context: SQLProcessorContext,
): void => {
  addType(value, context);
  context.builder.addSQL(' IS NULL');
};

const typesOfOtherColumns = [
  'SQL_COLUMN_AUTO_INCREMENT',
  'SQL_COLUMN_SERIAL',
  'SQL_COLUMN_BIGSERIAL',
];

export const DuckDBJSONFieldProcessor: SQLProcessor<SQLJSONField> =
  SQLProcessor({
    canHandle: 'SQL_JSON_FIELD',
    handle: (field, context) => {
      const { type, collation } = field;
      if (type !== undefined && !SQLToken.check(type))
        throw new DataError('Expected an SQL token built by Dumbo');

      switch (type?.sqlTokenType) {
        case 'SQL_COLUMN_JSON':
        case 'SQL_COLUMN_JSONB':
          addFieldCall('json_extract', field, context);
          return;
        case undefined:
        case 'SQL_COLUMN_TEXT':
        case 'SQL_COLUMN_VARCHAR':
          addFieldCall('json_extract_string', field, context);
          if (collation !== undefined) {
            context.builder.addSQL(' ');
            processSQLToken(collation, context);
          }
          return;
      }

      if (typesOfOtherColumns.includes(type!.sqlTokenType))
        throw new InvalidOperationError(
          `A JSON field cannot be read as ${type!.sqlTokenType}`,
        );
      context.builder.addSQL('CAST(');
      addFieldCall('json_extract_string', field, context);
      context.builder.addSQL(' AS ');
      processSQLToken(type!, context);
      context.builder.addSQL(')');
    },
  });

export const DuckDBCollationProcessor: SQLProcessor<SQLCollation> =
  SQLProcessor({
    canHandle: 'SQL_COLLATION',
    handle: (token, { builder, mapper }) => {
      const name =
        token.collation === 'binary' ? 'C' : token.locale!.replaceAll('-', '_');
      builder.addSQL(`COLLATE ${mapper.mapIdentifier(name)}`);
    },
  });

export const DuckDBJSONElementProcessor: SQLProcessor<SQLJSONElement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENT',
    handle: ({ alias }, { builder, mapper }) =>
      builder.addSQL(
        alias !== undefined ? `${mapper.mapIdentifier(alias)}.value` : 'value',
      ),
  });

export const DuckDBJSONTextProcessor: SQLProcessor<SQLJSONText> = SQLProcessor({
  canHandle: 'SQL_JSON_TEXT',
  handle: ({ json }, { builder }) => {
    builder.addSQL('CAST(');
    if (typeof json === 'string') builder.addParam(json);
    else if (SQLPlain.check(json)) builder.addSQL(json.value);
    else throw new DataError('Expected an SQL token built by Dumbo');
    builder.addSQL(' AS JSON)');
  },
});

export const DuckDBJSONIsTypeProcessor: SQLProcessor<SQLJSONIsType> =
  SQLProcessor({
    canHandle: 'SQL_JSON_IS_TYPE',
    handle: ({ value, types }, context) =>
      addIsOneOf(
        value,
        types.flatMap((type) => {
          if (!Object.hasOwn(typeNames, type))
            throw new DataError(`Unknown JSON value type: ${type}`);
          return typeNames[type];
        }),
        context,
      ),
  });

export const DuckDBJSONMayBeArrayProcessor: SQLProcessor<SQLJSONMayBeArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MAY_BE_ARRAY',
    handle: ({ value }, context) => {
      if (isTokenizedSQL(value)) processSQL(value, context);
      else processSQLToken(value, context);
      context.builder.addSQL(" LIKE '[%'");
    },
  });

export const DuckDBJSONArrayLengthProcessor: SQLProcessor<SQLJSONArrayLength> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ARRAY_LENGTH',
    handle: ({ value }, context) => {
      context.builder.addSQL('json_array_length(');
      addJSON(value, context);
      context.builder.addSQL(')');
    },
  });

const addElements = (
  value: SQLJSONValue | SQLJSONAsArray,
  context: SQLProcessorContext,
): void => {
  context.builder.addSQL('json_extract(');
  addJSON(value, context);
  context.builder.addSQL(", '$[*]')");
};

export const DuckDBJSONElementsProcessor: SQLProcessor<SQLJSONElements> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENTS',
    handle: (
      { value, alias = 'json_elements', valueColumn = 'value' },
      context,
    ) => {
      const { builder, mapper } = context;
      builder.addSQL('(SELECT unnest(');
      addElements(
        SQLJSONKnownArray.check(value) ? value.value : value,
        context,
      );
      builder.addSQL(
        `)) AS ${mapper.mapIdentifier(alias)}(${mapper.mapIdentifier(valueColumn)})`,
      );
    },
  });

export const DuckDBJSONKnownArrayProcessor: SQLProcessor<SQLJSONKnownArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_KNOWN_ARRAY',
    handle: ({ value }, context) => addJSON(value, context),
  });

export const DuckDBJSONAsArrayProcessor: SQLProcessor<SQLJSONAsArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_AS_ARRAY',
    handle: ({ value }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsArray(value, context);
      context.builder.addSQL(' THEN ');
      addJSON(value, context);
      context.builder.addSQL(' ELSE json_array(');
      addJSON(value, context);
      context.builder.addSQL(') END');
    },
  });

export const DuckDBJSONMergeProcessor: SQLProcessor<SQLJSONMerge> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MERGE',
    handle: ({ target, value }, context) => {
      context.builder.addSQL('json_merge_patch(');
      addJSON(target, context);
      context.builder.addSQL(', ');
      addJSONArgument(value, context);
      context.builder.addSQL(')');
    },
  });

export const DuckDBJSONRemoveProcessor: SQLProcessor<SQLJSONRemove> =
  SQLProcessor({
    canHandle: 'SQL_JSON_REMOVE',
    handle: ({ target, path }, context) => {
      context.builder.addSQL('json_remove(');
      addJSON(target, context);
      context.builder.addSQL(`, ${pointer(path)})`);
    },
  });

export const DuckDBJSONSetProcessor: SQLProcessor<SQLJSONSet> = SQLProcessor({
  canHandle: 'SQL_JSON_SET',
  handle: ({ target, path, value }, context) => {
    context.builder.addSQL('json_set(');
    addJSON(target, context);
    context.builder.addSQL(`, ${pointer(path)}, `);
    addJSONArgumentOrNull(value, context);
    context.builder.addSQL(')');
  },
});

export const DuckDBJSONReplaceProcessor: SQLProcessor<SQLJSONReplace> =
  SQLProcessor({
    canHandle: 'SQL_JSON_REPLACE',
    handle: ({ target, path, value }, context) => {
      context.builder.addSQL('COALESCE(json_replace(');
      addJSON(target, context);
      context.builder.addSQL(`, ${pointer(path)}, `);
      addJSONArgument(value, context);
      context.builder.addSQL('), ');
      addJSON(target, context);
      context.builder.addSQL(')');
    },
  });

export const DuckDBJSONObjectProcessor: SQLProcessor<SQLJSONObject> =
  SQLProcessor({
    canHandle: 'SQL_JSON_OBJECT',
    handle: ({ fields }, context) => {
      context.builder.addSQL('json_object(');
      Object.entries(fields).forEach(([key, value], index) => {
        if (index > 0) context.builder.addSQL(', ');
        context.builder.addSQL(`${literal(key)}, `);
        addJSONArgument(value, context);
      });
      context.builder.addSQL(')');
    },
  });

export const DuckDBJSONOfProcessor: SQLProcessor<SQLJSONOf> = SQLProcessor({
  canHandle: 'SQL_JSON_OF',
  handle: ({ value }, context) => {
    if (!isTokenizedSQL(value)) {
      processSQLToken(value, context);
      return;
    }
    context.builder.addSQL('to_json(');
    processSQL(value, context);
    context.builder.addSQL(')');
  },
});

export const DuckDBJSONAppendProcessor: SQLProcessor<SQLJSONAppend> =
  SQLProcessor({
    canHandle: 'SQL_JSON_APPEND',
    handle: ({ array, value }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsMissing(array, context);
      context.builder.addSQL(' THEN json_array(');
      addJSONArgument(value, context);
      context.builder.addSQL(') WHEN ');
      addIsArray(array, context);
      context.builder.addSQL(' THEN json_insert(');
      addJSON(array, context);
      context.builder.addSQL(", '$[#]', ");
      addJSONArgumentOrNull(value, context);
      context.builder.addSQL(') ELSE ');
      addJSON(array, context);
      context.builder.addSQL(' END');
    },
  });

const addText = (value: SQLJSONValue, context: SQLProcessorContext): void => {
  if (SQLJSONField.check(value)) {
    addFieldCall('json_extract_string', value, context);
    return;
  }
  context.builder.addSQL('json_extract_string(');
  addJSON(value, context);
  context.builder.addSQL(", '')");
};

const addSum = (
  value: SQLJSONValue,
  by: number | bigint,
  type: 'HUGEINT' | 'DOUBLE',
  context: SQLProcessorContext,
): void => {
  context.builder.addSQL('TRY_CAST(');
  addText(value, context);
  context.builder.addSQL(` AS ${type}) + CAST(`);
  context.builder.addParam(by);
  context.builder.addSQL(` AS ${type})`);
};

export const DuckDBJSONIncrementProcessor: SQLProcessor<SQLJSONIncrement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_INCREMENT',
    handle: ({ value, by }, context) => {
      const { builder } = context;
      const isWhole = typeof by === 'bigint' || Number.isInteger(by);

      builder.addSQL('CASE WHEN ');
      addIsMissing(value, context);
      builder.addSQL(' THEN to_json(CAST(');
      builder.addParam(by);
      builder.addSQL(isWhole ? ' AS HUGEINT)' : ' AS DOUBLE)');
      if (typeof by === 'bigint') builder.addSQL('::VARCHAR');

      if (typeof by === 'bigint') {
        builder.addSQL(') WHEN regexp_full_match(');
        addText(value, context);
        builder.addSQL(", '-?[0-9]+') THEN to_json(CAST(");
        addSum(value, by, 'HUGEINT', context);
        builder.addSQL(' AS VARCHAR)');
      } else {
        if (isWhole) {
          builder.addSQL(') WHEN ');
          addIsOneOf(value, wholeNumbers, context);
          builder.addSQL(' THEN to_json(');
          addSum(value, by, 'HUGEINT', context);
        }
        builder.addSQL(') WHEN ');
        addIsOneOf(value, typeNames['value_type:json:number'], context);
        builder.addSQL(' THEN to_json(');
        addSum(value, by, 'DOUBLE', context);
      }

      builder.addSQL(') ELSE ');
      addJSON(value, context);
      builder.addSQL(' END');
    },
  });

export const DuckDBJSONCoalesceProcessor: SQLProcessor<SQLJSONCoalesce> =
  SQLProcessor({
    canHandle: 'SQL_JSON_COALESCE',
    handle: ({ value, fallback }, context) => {
      context.builder.addSQL('COALESCE(');
      addJSON(value, context);
      context.builder.addSQL(', ');
      addJSONArgument(fallback, context);
      context.builder.addSQL(')');
    },
  });

export const DuckDBJSONPadArrayProcessor: SQLProcessor<SQLJSONPadArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PAD_ARRAY',
    handle: ({ value, length: unchecked }, context) => {
      const length = jsonArrayPadLength(unchecked);
      context.builder.addSQL('CASE WHEN ');
      addIsArray(value, context);
      context.builder.addSQL(' AND json_array_length(');
      addJSON(value, context);
      context.builder.addSQL(`) < ${length} THEN to_json(list_resize(`);
      addElements(value, context);
      context.builder.addSQL(`, ${length}, 'null'::JSON)) ELSE `);
      addJSON(value, context);
      context.builder.addSQL(' END');
    },
  });

export const DuckDBJSONWithoutProcessor: SQLProcessor<SQLJSONWithout> =
  SQLProcessor({
    canHandle: 'SQL_JSON_WITHOUT',
    handle: ({ value, key }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsArray(value, context);
      context.builder.addSQL(' THEN json_replace(');
      addJSON(value, context);
      context.builder.addSQL(
        `, ${pointer([key])}, 'null'::JSON) ELSE json_remove(`,
      );
      addJSON(value, context);
      context.builder.addSQL(`, ${pointer([key])}) END`);
    },
  });

export const duckdbJSONProcessors = [
  DuckDBJSONFieldProcessor,
  DuckDBCollationProcessor,
  DuckDBJSONElementProcessor,
  DuckDBJSONTextProcessor,
  DuckDBJSONIsTypeProcessor,
  DuckDBJSONMayBeArrayProcessor,
  DuckDBJSONArrayLengthProcessor,
  DuckDBJSONElementsProcessor,
  DuckDBJSONKnownArrayProcessor,
  DuckDBJSONAsArrayProcessor,
  DuckDBJSONMergeProcessor,
  DuckDBJSONRemoveProcessor,
  DuckDBJSONSetProcessor,
  DuckDBJSONReplaceProcessor,
  DuckDBJSONObjectProcessor,
  DuckDBJSONOfProcessor,
  DuckDBJSONAppendProcessor,
  DuckDBJSONIncrementProcessor,
  DuckDBJSONCoalesceProcessor,
  DuckDBJSONPadArrayProcessor,
  DuckDBJSONWithoutProcessor,
] as const;
