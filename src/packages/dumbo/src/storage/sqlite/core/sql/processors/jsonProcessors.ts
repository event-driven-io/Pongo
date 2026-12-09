import {
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  SQLToken,
  type JSONValueTypeName,
  SQLJSONIsType,
  type SQLJSONAppend,
  type SQLJSONIncrement,
  type SQLJSONArrayLength,
  type SQLJSONMerge,
  type SQLJSONOf,
  type SQLJSONRemove,
  type SQLJSONSet,
  type SQLJSONTarget,
  type SQLJSONElement,
  type SQLJSONElements,
  type SQLJSONMayBeArray,
  type SQLJSONText,
  type SQLJSONValue,
  type SQLProcessorContext,
} from '../../../../../core';
import { SQLiteJSON } from '../json';

const addJSONValue = (
  value: SQLJSONValue | SQLJSONTarget | SQLJSONOf | SQLJSONAppend,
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

const addJSONArgument = (value: unknown, context: SQLProcessorContext) => {
  if (isTokenizedSQL(value) || SQLToken.check(value)) {
    addJSONValue(value as SQLJSONValue, context);
    return;
  }
  context.builder.addSQL('json(');
  context.builder.addParam(context.serializer.serialize(value));
  context.builder.addSQL(')');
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
    handle: ({ target, value }, context) => {
      context.builder.addSQL('json_patch(');
      addJSONValue(target, context);
      context.builder.addSQL(', ');
      addJSONArgument(value, context);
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
    addJSONArgument(value, context);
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

const addIsType = (
  value: SQLJSONValue,
  type: JSONValueTypeName,
  context: SQLProcessorContext,
) => processSQLToken(SQLJSONIsType.from({ value, types: [type] }), context);

const addIsMissing = (value: SQLJSONValue, context: SQLProcessorContext) => {
  addDocumentAndPath('json_type', value, context);
  context.builder.addSQL(' IS NULL');
};

export const SQLiteJSONAppendProcessor: SQLProcessor<SQLJSONAppend> =
  SQLProcessor({
    canHandle: 'SQL_JSON_APPEND',
    handle: ({ array, value }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsMissing(array, context);
      context.builder.addSQL(' THEN json_array(');
      addJSONArgument(value, context);
      context.builder.addSQL(') WHEN ');
      addIsType(array, 'value_type:json:array', context);
      context.builder.addSQL(' THEN json_insert(');
      addJSONValue(array, context);
      context.builder.addSQL(", '$[#]', ");
      addJSONArgument(value, context);
      context.builder.addSQL(') ELSE ');
      addJSONValue(array, context);
      context.builder.addSQL(' END');
    },
  });

export const SQLiteJSONIncrementProcessor: SQLProcessor<SQLJSONIncrement> =
  SQLProcessor({
    canHandle: 'SQL_JSON_INCREMENT',
    handle: ({ value, by }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsMissing(value, context);
      context.builder.addSQL(' THEN ');
      context.builder.addParam(by);
      context.builder.addSQL(' WHEN ');
      addIsType(value, 'value_type:json:number', context);
      context.builder.addSQL(' THEN ');
      addJSONValue(value, context);
      context.builder.addSQL(' + ');
      context.builder.addParam(by);
      context.builder.addSQL(' ELSE ');
      addJSONValue(value, context);
      context.builder.addSQL(' END');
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
  SQLiteJSONIncrementProcessor,
] as const;
