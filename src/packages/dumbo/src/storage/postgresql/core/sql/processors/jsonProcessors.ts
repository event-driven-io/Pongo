import {
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  type SQLJSONArrayLength,
  type SQLJSONContains,
  type SQLJSONElement,
  type SQLJSONElements,
  type SQLJSONIsType,
  type SQLJSONMatchesPath,
  type SQLJSONPathValues,
  type SQLJSONValue,
  type SQLProcessorContext,
} from '../../../../../core';

const addJSONValue = (value: SQLJSONValue, context: SQLProcessorContext) =>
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

export const PostgreSQLJSONIsTypeProcessor: SQLProcessor<SQLJSONIsType> =
  SQLProcessor({
    canHandle: 'SQL_JSON_IS_TYPE',
    handle: ({ value, type }, context) => {
      context.builder.addSQL('jsonb_typeof(');
      addJSONValue(value, context);
      context.builder.addSQL(`) = '${type.split(':').at(-1)}'`);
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

export const postgreSQLJSONProcessors = [
  PostgreSQLJSONElementProcessor,
  PostgreSQLJSONIsTypeProcessor,
  PostgreSQLJSONArrayLengthProcessor,
  PostgreSQLJSONElementsProcessor,
  PostgreSQLJSONContainsProcessor,
  PostgreSQLJSONMatchesPathProcessor,
  PostgreSQLJSONPathValuesProcessor,
] as const;
