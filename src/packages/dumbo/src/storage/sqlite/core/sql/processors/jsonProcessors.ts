import {
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  type JSONValueTypeName,
  type SQLJSONAppend,
  type SQLJSONArrayLength,
  type SQLJSONMerge,
  type SQLJSONOf,
  type SQLJSONRemove,
  type SQLJSONSet,
  type SQLJSONSetValue,
  type SQLJSONElement,
  type SQLJSONElements,
  type SQLJSONIsType,
  type SQLJSONMayBeArray,
  type SQLJSONText,
  type SQLJSONValue,
  type SQLProcessorContext,
} from '../../../../../core';
import { SQLiteJSON } from '../json';

const addJSONValue = (
  value: SQLJSONValue | SQLJSONSetValue,
  context: SQLProcessorContext,
) =>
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

const typeNames: Record<JSONValueTypeName, string[]> = {
  'value_type:json:object': ['object'],
  'value_type:json:array': ['array'],
  'value_type:json:string': ['text'],
  'value_type:json:number': ['integer', 'real'],
  'value_type:json:boolean': ['true', 'false'],
  'value_type:json:null': ['null'],
};

const typeCheck = (types: readonly JSONValueTypeName[]): string => {
  const names = types
    .flatMap((type) => typeNames[type])
    .map((name) => `'${name}'`);
  return names.length === 1 ? `= ${names[0]}` : `IN (${names.join(', ')})`;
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
    handle: ({ value, types }, context) => {
      if (!isTokenizedSQL(value) && value.sqlTokenType === 'SQL_JSON_ELEMENT')
        context.builder.addSQL(
          value.alias !== undefined ? `${value.alias}.type` : 'type',
        );
      else addDocumentAndPath('json_type', value, context);
      context.builder.addSQL(` ${typeCheck(types)}`);
    },
  });

export const SQLiteJSONTextProcessor: SQLProcessor<SQLJSONText> = SQLProcessor({
  canHandle: 'SQL_JSON_TEXT',
  handle: ({ json }, { builder }) => {
    builder.addSQL('json(');
    if (typeof json === 'string') builder.addParam(json);
    else builder.addSQL(json.value);
    builder.addSQL(')');
  },
});

export const SQLiteJSONMayBeArrayProcessor: SQLProcessor<SQLJSONMayBeArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MAY_BE_ARRAY',
    handle: ({ value }, context) => {
      addJSONValue(value, context);
      context.builder.addSQL(" >= '[' AND ");
      addJSONValue(value, context);
      context.builder.addSQL(" < '\\'");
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

export const SQLiteJSONMergeProcessor: SQLProcessor<SQLJSONMerge> =
  SQLProcessor({
    canHandle: 'SQL_JSON_MERGE',
    handle: ({ target, json }, context) => {
      context.builder.addSQL('json_patch(');
      addJSONValue(target, context);
      context.builder.addSQL(', ');
      context.builder.addParam(json);
      context.builder.addSQL(')');
    },
  });

export const SQLiteJSONRemoveProcessor: SQLProcessor<SQLJSONRemove> =
  SQLProcessor({
    canHandle: 'SQL_JSON_REMOVE',
    handle: ({ target, path }, context) => {
      context.builder.addSQL('json_remove(');
      addJSONValue(target, context);
      context.builder.addSQL(`, ${SQLiteJSON.path(path).value})`);
    },
  });

export const SQLiteJSONSetProcessor: SQLProcessor<SQLJSONSet> = SQLProcessor({
  canHandle: 'SQL_JSON_SET',
  handle: ({ target, path, value }, context) => {
    context.builder.addSQL('json_set(');
    addJSONValue(target, context);
    context.builder.addSQL(`, ${SQLiteJSON.path(path).value}, `);
    addJSONValue(value, context);
    context.builder.addSQL(')');
  },
});

export const SQLiteJSONOfProcessor: SQLProcessor<SQLJSONOf> = SQLProcessor({
  canHandle: 'SQL_JSON_OF',
  handle: ({ value }, context) => {
    context.builder.addSQL('json_quote(');
    processSQL(value, context);
    context.builder.addSQL(')');
  },
});

export const SQLiteJSONAppendProcessor: SQLProcessor<SQLJSONAppend> =
  SQLProcessor({
    canHandle: 'SQL_JSON_APPEND',
    handle: ({ array, json }, context) => {
      context.builder.addSQL('CASE WHEN json_type(');
      addJSONValue(array, context);
      context.builder.addSQL(") = 'array' THEN json_insert(");
      addJSONValue(array, context);
      context.builder.addSQL(", '$[#]', json(");
      context.builder.addParam(json);
      context.builder.addSQL(')) ELSE json_array(json(');
      context.builder.addParam(json);
      context.builder.addSQL(')) END');
    },
  });

export const sqliteJSONProcessors = [
  SQLiteJSONElementProcessor,
  SQLiteJSONIsTypeProcessor,
  SQLiteJSONTextProcessor,
  SQLiteJSONMayBeArrayProcessor,
  SQLiteJSONArrayLengthProcessor,
  SQLiteJSONElementsProcessor,
  SQLiteJSONMergeProcessor,
  SQLiteJSONRemoveProcessor,
  SQLiteJSONSetProcessor,
  SQLiteJSONOfProcessor,
  SQLiteJSONAppendProcessor,
] as const;
