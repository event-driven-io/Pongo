import {
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  SQL,
  type SQLJSONAppend,
  type SQLJSONArrayLength,
  type SQLJSONMerge,
  type SQLJSONOf,
  type SQLJSONRemove,
  type SQLJSONSet,
  type SQLJSONContains,
  type SQLJSONElement,
  type SQLJSONElements,
  type JSONValueTypeName,
  type SQLJSONIsType,
  type SQLJSONList,
  type SQLJSONMayBeArray,
  type SQLJSONText,
  type SQLJSONMatchesPath,
  type SQLJSONPathValues,
  type SQLJSONValue,
  type SQLJSONSetValue,
  type SQLProcessorContext,
} from '../../../../../core';
import { PostgreSQLJSON } from '../json';

const addJSONValue = (
  value: SQLJSONValue | SQLJSONSetValue,
  context: SQLProcessorContext,
) =>
  isTokenizedSQL(value)
    ? processSQL(value, context)
    : processSQLToken(value, context);

const addAlias = (
  alias: string,
  valueColumn: string | undefined,
  context: SQLProcessorContext,
) => context.builder.addSQL(` AS ${alias}(${valueColumn ?? 'value'})`);

export const PostgreSQLJSONElementProcessor: SQLProcessor<SQLJSONElement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENT',
    handle: ({ alias }, { builder }) =>
      builder.addSQL(alias !== undefined ? `${alias}.value` : 'value'),
  });

const typeName = (type: JSONValueTypeName): string =>
  `'${type.split(':').at(-1)}'`;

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
      else builder.addSQL(json.value);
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
    handle: ({ values, alias, column }, { builder, serializer }) => {
      builder.addSQL('(VALUES (');
      builder.addParam(values.map((value) => serializer.serialize(value)));
      builder.addSQL(`::jsonb[])) AS ${alias}(${column})`);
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
      addJSONValue(value, context);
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
    handle: ({ target, json }, context) => {
      addJSONValue(target, context);
      context.builder.addSQL(' || ');
      context.builder.addParam(json);
      context.builder.addSQL('::jsonb');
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
      addJSONValue(value, context);
      context.builder.addSQL(', true)');
    },
  });

export const PostgreSQLJSONOfProcessor: SQLProcessor<SQLJSONOf> = SQLProcessor({
  canHandle: 'SQL_JSON_OF',
  handle: ({ value }, context) => {
    context.builder.addSQL('to_jsonb(');
    processSQL(value, context);
    context.builder.addSQL(')');
  },
});

export const PostgreSQLJSONAppendProcessor: SQLProcessor<SQLJSONAppend> =
  SQLProcessor({
    canHandle: 'SQL_JSON_APPEND',
    handle: ({ array, json }, context) => {
      context.builder.addSQL('COALESCE(');
      addJSONValue(array, context);
      context.builder.addSQL(", '[]'::jsonb) || jsonb_build_array(");
      context.builder.addParam(json);
      context.builder.addSQL('::jsonb)');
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
  PostgreSQLJSONAppendProcessor,
] as const;
