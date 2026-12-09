import {
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  type JSONValueTypeName,
  type SQLJSONArrayLength,
  type SQLJSONElement,
  type SQLJSONElements,
  type SQLJSONIsType,
  type SQLJSONValue,
  type SQLProcessorContext,
} from '../../../../../core';
import { SQLiteJSON } from '../json';

const addJSONValue = (value: SQLJSONValue, context: SQLProcessorContext) =>
  isTokenizedSQL(value)
    ? processSQL(value, context)
    : processSQLToken(value, context);

const addDocumentAndPath = (
  name: string,
  value: SQLJSONValue,
  context: SQLProcessorContext,
) => {
  context.builder.addSQL(`${name}(`);
  if (!isTokenizedSQL(value) && value.sqlTokenType === 'SQL_JSON_FIELD') {
    processSQL(value.source, context);
    context.builder.addSQL(`, ${SQLiteJSON.path(value.path).value}`);
  } else addJSONValue(value, context);
  context.builder.addSQL(')');
};

const typeChecks: Record<JSONValueTypeName, string> = {
  'value_type:json:object': "= 'object'",
  'value_type:json:array': "= 'array'",
  'value_type:json:string': "= 'text'",
  'value_type:json:number': "IN ('integer', 'real')",
  'value_type:json:boolean': "IN ('true', 'false')",
  'value_type:json:null': "= 'null'",
};

export const SQLiteJSONElementProcessor: SQLProcessor<SQLJSONElement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENT',
    handle: ({ alias }, { builder }) =>
      builder.addSQL(alias !== undefined ? `${alias}.value` : 'value'),
  });

export const SQLiteJSONIsTypeProcessor: SQLProcessor<SQLJSONIsType> =
  SQLProcessor({
    canHandle: 'SQL_JSON_IS_TYPE',
    handle: ({ value, type }, context) => {
      if (!isTokenizedSQL(value) && value.sqlTokenType === 'SQL_JSON_ELEMENT')
        context.builder.addSQL(
          value.alias !== undefined ? `${value.alias}.type` : 'type',
        );
      else addDocumentAndPath('json_type', value, context);
      context.builder.addSQL(` ${typeChecks[type]}`);
    },
  });

export const SQLiteJSONArrayLengthProcessor: SQLProcessor<SQLJSONArrayLength> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ARRAY_LENGTH',
    handle: ({ value }, context) => {
      context.builder.addSQL('json_array_length(');
      addJSONValue(value, context);
      context.builder.addSQL(')');
    },
  });

export const SQLiteJSONElementsProcessor: SQLProcessor<SQLJSONElements> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENTS',
    handle: ({ value, alias, valueColumn }, context) => {
      if (valueColumn !== undefined)
        throw new InvalidOperationError(
          `SQLite cannot rename the value column of JSON elements to "${valueColumn}"`,
        );
      addDocumentAndPath('json_each', value, context);
      if (alias !== undefined) context.builder.addSQL(` AS ${alias}`);
    },
  });

export const sqliteJSONProcessors = [
  SQLiteJSONElementProcessor,
  SQLiteJSONIsTypeProcessor,
  SQLiteJSONArrayLengthProcessor,
  SQLiteJSONElementsProcessor,
] as const;
