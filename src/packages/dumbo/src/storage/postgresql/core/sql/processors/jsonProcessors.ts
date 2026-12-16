import {
  DataError,
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  SQLToken,
  SQL,
  SQLJSONAsArray,
  SQLJSONIsType,
  SQLJSONKnownArray,
  SQLPlain,
  type SQLJSONAppend,
  type SQLJSONIncrement,
  type SQLJSONCoalesce,
  type SQLJSONPadArray,
  type SQLJSONReplace,
  type SQLJSONWithout,
  type TokenizedSQL,
  type SQLJSONArrayLength,
  type SQLJSONMerge,
  type SQLJSONOf,
  type SQLJSONObject,
  type SQLJSONRemove,
  type SQLJSONSet,
  type SQLJSONContains,
  type SQLJSONElement,
  type SQLJSONElements,
  type JSONValueTypeName,
  type SQLJSONList,
  type SQLJSONMayBeArray,
  type SQLJSONText,
  type SQLJSONMatchesPath,
  type SQLJSONPathValues,
  type SQLJSONValue,
  type SQLJSONTarget,
  type SQLProcessorContext,
} from '../../../../../core';
import { jsonArrayPadLength } from '../../../../../core/sql/jsonPathLimits';
import { PostgreSQLJSON } from '../json';

const addJSONValue = (
  value:
    SQLJSONValue | SQLJSONTarget | SQLJSONOf | SQLJSONAppend | SQLJSONAsArray,
  context: SQLProcessorContext,
) =>
  isTokenizedSQL(value)
    ? processSQL(value, context)
    : processSQLToken(value, context);

const addAlias = (
  alias: string,
  valueColumn: string | undefined,
  { builder, mapper }: SQLProcessorContext,
) =>
  builder.addSQL(
    ` AS ${mapper.mapIdentifier(alias)}(${valueColumn !== undefined ? mapper.mapIdentifier(valueColumn) : 'value'})`,
  );

const addJSONArgument = (value: unknown, context: SQLProcessorContext) => {
  if (isTokenizedSQL(value) || SQLToken.check(value)) {
    addJSONValue(value as SQLJSONValue, context);
    return;
  }
  context.builder.addParam(context.serializer.serialize(value));
  context.builder.addSQL('::jsonb');
};

export const PostgreSQLJSONElementProcessor: SQLProcessor<SQLJSONElement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENT',
    handle: ({ alias }, { builder, mapper }) =>
      builder.addSQL(
        alias !== undefined ? `${mapper.mapIdentifier(alias)}.value` : 'value',
      ),
  });

const typeNames: Record<JSONValueTypeName, string> = {
  'value_type:json:object': "'object'",
  'value_type:json:array': "'array'",
  'value_type:json:string': "'string'",
  'value_type:json:number': "'number'",
  'value_type:json:boolean': "'boolean'",
  'value_type:json:null': "'null'",
};

const typeName = (type: JSONValueTypeName): string => {
  if (!Object.hasOwn(typeNames, type))
    throw new DataError(`Unknown JSON value type: ${type}`);
  return typeNames[type];
};

const sameTypes = (
  types: readonly JSONValueTypeName[],
  expected: readonly JSONValueTypeName[],
): boolean =>
  types.length === expected.length &&
  expected.every((type) => types.includes(type));

const sortOrderChecks: [readonly JSONValueTypeName[], string][] = [
  [['value_type:json:array', 'value_type:json:object'], "> 'true'::jsonb"],
  [
    [
      'value_type:json:null',
      'value_type:json:string',
      'value_type:json:number',
      'value_type:json:boolean',
    ],
    "<= 'true'::jsonb",
  ],
  [
    [
      'value_type:json:null',
      'value_type:json:string',
      'value_type:json:number',
    ],
    "< 'false'::jsonb",
  ],
];

export const PostgreSQLJSONIsTypeProcessor: SQLProcessor<SQLJSONIsType> =
  SQLProcessor({
    canHandle: 'SQL_JSON_IS_TYPE',
    handle: ({ value, types, indexable }, context) => {
      if (indexable) {
        const check = sortOrderChecks.find(([expected]) =>
          sameTypes(types, expected),
        );
        if (check === undefined)
          throw new InvalidOperationError(
            `PostgreSQL cannot select ${types.join(', ')} by sort order`,
          );
        addJSONValue(value, context);
        context.builder.addSQL(` ${check[1]}`);
        return;
      }
      context.builder.addSQL('jsonb_typeof(');
      addJSONValue(value, context);
      context.builder.addSQL(
        types.length === 1
          ? `) = ${typeName(types[0]!)}`
          : `) IN (${types.map(typeName).join(', ')})`,
      );
    },
  });

export const PostgreSQLJSONTextProcessor: SQLProcessor<SQLJSONText> =
  SQLProcessor({
    canHandle: 'SQL_JSON_TEXT',
    handle: ({ json }, { builder }) => {
      if (typeof json === 'string') builder.addParam(json);
      else if (SQLPlain.check(json)) builder.addSQL(json.value);
      else throw new DataError('Expected an SQL token built by Dumbo');
      builder.addSQL('::jsonb');
    },
  });

export const PostgreSQLJSONMayBeArrayProcessor: SQLProcessor<SQLJSONMayBeArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MAY_BE_ARRAY',
    handle: ({ value }, context) => {
      addJSONValue(value, context);
      context.builder.addSQL(" LIKE '[%'");
    },
  });

export const PostgreSQLJSONListProcessor: SQLProcessor<SQLJSONList> =
  SQLProcessor({
    canHandle: 'SQL_JSON_LIST',
    handle: ({ values, alias, column }, { builder, mapper, serializer }) => {
      builder.addSQL('(VALUES (');
      builder.addParam(values.map((value) => serializer.serialize(value)));
      builder.addSQL(
        `::jsonb[])) AS ${mapper.mapIdentifier(alias)}(${mapper.mapIdentifier(column)})`,
      );
    },
  });

export const PostgreSQLJSONArrayLengthProcessor: SQLProcessor<SQLJSONArrayLength> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ARRAY_LENGTH',
    handle: ({ value }, context) => {
      context.builder.addSQL('jsonb_array_length(');
      addJSONValue(value, context);
      context.builder.addSQL(')');
    },
  });

export const PostgreSQLJSONElementsProcessor: SQLProcessor<SQLJSONElements> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENTS',
    handle: ({ value, alias, valueColumn }, context) => {
      context.builder.addSQL('jsonb_array_elements(');
      if (SQLJSONKnownArray.check(value)) addJSONValue(value.value, context);
      else if (SQLJSONAsArray.check(value)) addJSONValue(value, context);
      else {
        context.builder.addSQL('CASE WHEN jsonb_typeof(');
        addJSONValue(value, context);
        context.builder.addSQL(") = 'array' THEN ");
        addJSONValue(value, context);
        context.builder.addSQL(" ELSE '[]'::jsonb END");
      }
      context.builder.addSQL(')');
      if (alias !== undefined) addAlias(alias, valueColumn, context);
    },
  });

export const PostgreSQLJSONContainsProcessor: SQLProcessor<SQLJSONContains> =
  SQLProcessor({
    canHandle: 'SQL_JSON_CONTAINS',
    handle: ({ source, json }, context) => {
      addJSONValue(source, context);
      context.builder.addSQL(' @> ');
      context.builder.addParam(json);
      context.builder.addSQL('::jsonb');
    },
  });

export const PostgreSQLJSONMatchesPathProcessor: SQLProcessor<SQLJSONMatchesPath> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MATCHES_PATH',
    handle: ({ source, jsonPath }, context) => {
      addJSONValue(source, context);
      context.builder.addSQL(' @? ');
      context.builder.addParam(jsonPath);
      context.builder.addSQL('::jsonpath');
    },
  });

export const PostgreSQLJSONPathValuesProcessor: SQLProcessor<SQLJSONPathValues> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PATH_VALUES',
    handle: ({ source, jsonPath, alias, valueColumn }, context) => {
      context.builder.addSQL('jsonb_path_query(');
      addJSONValue(source, context);
      context.builder.addSQL(', ');
      context.builder.addParam(jsonPath);
      context.builder.addSQL('::jsonpath)');
      addAlias(alias, valueColumn, context);
    },
  });

export const PostgreSQLJSONMergeProcessor: SQLProcessor<SQLJSONMerge> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MERGE',
    handle: ({ target, value }, context) => {
      addJSONValue(target, context);
      context.builder.addSQL(' || ');
      addJSONArgument(value, context);
    },
  });

export const PostgreSQLJSONRemoveProcessor: SQLProcessor<SQLJSONRemove> =
  SQLProcessor({
    canHandle: 'SQL_JSON_REMOVE',
    handle: ({ target, path }, context) => {
      addJSONValue(target, context);
      context.builder.addSQL(
        path.length === 1
          ? ` - ${SQL.literal(path[0]!).value}`
          : ` #- ${PostgreSQLJSON.path(path).value}`,
      );
    },
  });

export const PostgreSQLJSONSetProcessor: SQLProcessor<SQLJSONSet> =
  SQLProcessor({
    canHandle: 'SQL_JSON_SET',
    handle: ({ target, path, value }, context) => {
      context.builder.addSQL('jsonb_set(');
      addJSONValue(target, context);
      context.builder.addSQL(`, ${PostgreSQLJSON.path(path).value}, `);
      addJSONArgument(value, context);
      context.builder.addSQL(', true)');
    },
  });

export const PostgreSQLJSONObjectProcessor: SQLProcessor<SQLJSONObject> =
  SQLProcessor({
    canHandle: 'SQL_JSON_OBJECT',
    handle: ({ fields }, context) => {
      context.builder.addSQL('jsonb_build_object(');
      Object.entries(fields).forEach(([key, value], index) => {
        if (index > 0) context.builder.addSQL(', ');
        context.builder.addSQL(`${SQL.literal(key).value}, `);
        addJSONArgument(value, context);
      });
      context.builder.addSQL(')');
    },
  });

export const PostgreSQLJSONOfProcessor: SQLProcessor<SQLJSONOf> = SQLProcessor({
  canHandle: 'SQL_JSON_OF',
  handle: ({ value }, context) => {
    if (!isTokenizedSQL(value)) {
      processSQLToken(value, context);
      return;
    }
    context.builder.addSQL('to_jsonb(');
    processSQL(value, context);
    context.builder.addSQL(')');
  },
});

const addIsType = (
  value: SQLJSONValue,
  type: JSONValueTypeName,
  context: SQLProcessorContext,
) => processSQLToken(SQLJSONIsType.from({ value, types: [type] }), context);

export const PostgreSQLJSONKnownArrayProcessor: SQLProcessor<SQLJSONKnownArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_KNOWN_ARRAY',
    handle: ({ value }, context) => addJSONValue(value, context),
  });

export const PostgreSQLJSONAsArrayProcessor: SQLProcessor<SQLJSONAsArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_AS_ARRAY',
    handle: ({ value }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsType(value, 'value_type:json:array', context);
      context.builder.addSQL(' THEN ');
      addJSONValue(value, context);
      context.builder.addSQL(' ELSE jsonb_build_array(');
      addJSONValue(value, context);
      context.builder.addSQL(') END');
    },
  });

export const PostgreSQLJSONAppendProcessor: SQLProcessor<SQLJSONAppend> =
  SQLProcessor({
    canHandle: 'SQL_JSON_APPEND',
    handle: ({ array, value }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addJSONValue(array, context);
      context.builder.addSQL(' IS NULL THEN jsonb_build_array(');
      addJSONArgument(value, context);
      context.builder.addSQL(') WHEN ');
      addIsType(array, 'value_type:json:array', context);
      context.builder.addSQL(' THEN ');
      addJSONValue(array, context);
      context.builder.addSQL(' || jsonb_build_array(');
      addJSONArgument(value, context);
      context.builder.addSQL(') ELSE ');
      addJSONValue(array, context);
      context.builder.addSQL(' END');
    },
  });

const asSQL = (value: SQLJSONValue): SQL => SQL`${value}`;

const addSQL = (sql: SQL, context: SQLProcessorContext) =>
  processSQL(sql as unknown as TokenizedSQL, context);

export const PostgreSQLJSONIncrementProcessor: SQLProcessor<SQLJSONIncrement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_INCREMENT',
    handle: ({ value, by }, context) => {
      const { Numeric, BigInteger, Text } = SQL.column.type;
      const current = asSQL(value);

      if (typeof by === 'bigint') {
        const text = SQL`${current} #>> '{}'`;
        addSQL(
          SQL`CASE WHEN ${current} IS NULL THEN to_jsonb(${SQL.cast(SQL`${by}`, Text)}) WHEN ${text} ~ '^-?[0-9]+$' THEN to_jsonb(${SQL.cast(SQL`${SQL.cast(text, BigInteger)} + ${SQL.cast(SQL`${by}`, BigInteger)}`, Text)}) ELSE ${current} END`,
          context,
        );
        return;
      }

      addSQL(
        SQL`CASE WHEN ${current} IS NULL THEN to_jsonb(${SQL.cast(SQL`${by}`, Numeric)}) WHEN ${SQL.json.isType(current, 'value_type:json:number')} THEN to_jsonb(${SQL.cast(current, Numeric)} + ${SQL.cast(SQL`${by}`, Numeric)}) ELSE ${current} END`,
        context,
      );
    },
  });

export const PostgreSQLJSONCoalesceProcessor: SQLProcessor<SQLJSONCoalesce> =
  SQLProcessor({
    canHandle: 'SQL_JSON_COALESCE',
    handle: ({ value, fallback }, context) => {
      context.builder.addSQL('COALESCE(');
      addJSONValue(value, context);
      context.builder.addSQL(', ');
      addJSONArgument(fallback, context);
      context.builder.addSQL(')');
    },
  });

const isPosition = (key: string): boolean => /^[0-9]+$/.test(key);

export const PostgreSQLJSONReplaceProcessor: SQLProcessor<SQLJSONReplace> =
  SQLProcessor({
    canHandle: 'SQL_JSON_REPLACE',
    handle: ({ target, path, value }, context) => {
      context.builder.addSQL('jsonb_set_lax(');
      addJSONValue(target, context);
      context.builder.addSQL(`, ${PostgreSQLJSON.path(path).value}, `);
      addJSONArgument(value, context);
      context.builder.addSQL(", false, 'return_target')");
    },
  });

export const PostgreSQLJSONPadArrayProcessor: SQLProcessor<SQLJSONPadArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PAD_ARRAY',
    handle: (token, context) => {
      const { value } = token;
      const length = jsonArrayPadLength(token.length);
      context.builder.addSQL('CASE WHEN ');
      addIsType(value, 'value_type:json:array', context);
      context.builder.addSQL(' AND jsonb_array_length(');
      addJSONValue(value, context);
      context.builder.addSQL(`) < ${length} THEN `);
      addJSONValue(value, context);
      context.builder.addSQL(
        ` || (SELECT jsonb_agg('null'::jsonb) FROM generate_series(1, ${length} - jsonb_array_length(`,
      );
      addJSONValue(value, context);
      context.builder.addSQL('))) ELSE ');
      addJSONValue(value, context);
      context.builder.addSQL(' END');
    },
  });

export const PostgreSQLJSONWithoutProcessor: SQLProcessor<SQLJSONWithout> =
  SQLProcessor({
    canHandle: 'SQL_JSON_WITHOUT',
    handle: ({ value, key }, context) => {
      if (!isPosition(key)) {
        addJSONValue(value, context);
        context.builder.addSQL(` - ${SQL.literal(key).value}`);
        return;
      }
      const keyPath = PostgreSQLJSON.path([key]).value;
      context.builder.addSQL('CASE WHEN ');
      addIsType(value, 'value_type:json:array', context);
      context.builder.addSQL(' THEN jsonb_set(');
      addJSONValue(value, context);
      context.builder.addSQL(`, ${keyPath}, 'null'::jsonb, false) ELSE `);
      addJSONValue(value, context);
      context.builder.addSQL(` #- ${keyPath} END`);
    },
  });

export const postgreSQLJSONProcessors = [
  PostgreSQLJSONElementProcessor,
  PostgreSQLJSONIsTypeProcessor,
  PostgreSQLJSONTextProcessor,
  PostgreSQLJSONMayBeArrayProcessor,
  PostgreSQLJSONListProcessor,
  PostgreSQLJSONArrayLengthProcessor,
  PostgreSQLJSONElementsProcessor,
  PostgreSQLJSONContainsProcessor,
  PostgreSQLJSONMatchesPathProcessor,
  PostgreSQLJSONPathValuesProcessor,
  PostgreSQLJSONMergeProcessor,
  PostgreSQLJSONRemoveProcessor,
  PostgreSQLJSONSetProcessor,
  PostgreSQLJSONOfProcessor,
  PostgreSQLJSONObjectProcessor,
  PostgreSQLJSONAsArrayProcessor,
  PostgreSQLJSONKnownArrayProcessor,
  PostgreSQLJSONAppendProcessor,
  PostgreSQLJSONIncrementProcessor,
  PostgreSQLJSONCoalesceProcessor,
  PostgreSQLJSONReplaceProcessor,
  PostgreSQLJSONPadArrayProcessor,
  PostgreSQLJSONWithoutProcessor,
] as const;
