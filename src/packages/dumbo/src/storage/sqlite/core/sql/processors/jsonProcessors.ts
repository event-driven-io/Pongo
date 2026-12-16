import {
  DataError,
  InvalidOperationError,
  isTokenizedSQL,
  processSQL,
  processSQLToken,
  SQLProcessor,
  SQLToken,
  type JSONValueTypeName,
  SQLJSONAsArray,
  SQLJSONElement,
  SQLJSONField,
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
  SQL,
  type SQLJSONArrayLength,
  type SQLJSONMerge,
  type SQLJSONOf,
  type SQLJSONObject,
  type SQLJSONRemove,
  type SQLJSONSet,
  type SQLJSONTarget,
  type SQLJSONElements,
  type SQLJSONMayBeArray,
  type SQLJSONText,
  type SQLJSONValue,
  type SQLProcessorContext,
} from '../../../../../core';
import { jsonArrayPadLength } from '../../../../../core/sql/jsonPathLimits';
import { SQLiteJSON } from '../json';

const addJSONValue = (
  value:
    SQLJSONValue | SQLJSONTarget | SQLJSONOf | SQLJSONAppend | SQLJSONAsArray,
  context: SQLProcessorContext,
) =>
  isTokenizedSQL(value)
    ? processSQL(value, context)
    : processSQLToken(value, context);

const addDocumentAndPath = (
  name: string,
  value: SQLJSONValue | SQLJSONAsArray,
  context: SQLProcessorContext,
) => {
  context.builder.addSQL(`${name}(`);
  if (SQLJSONField.check(value)) {
    const { source } = value;
    processSQL(source, context);
    context.builder.addSQL(', ');
    SQLiteJSON.addReadPath(
      value.path,
      () => processSQL(source, context),
      context,
    );
  } else addJSONValue(value, context);
  context.builder.addSQL(')');
};

const addJSONText = (value: SQLJSONValue, context: SQLProcessorContext) => {
  if (!SQLJSONField.check(value)) {
    addJSONValue(value, context);
    return;
  }
  const { source, path } = value;
  processSQL(source, context);
  context.builder.addSQL(' -> ');
  SQLiteJSON.addReadPath(path, () => processSQL(source, context), context);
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
    .flatMap((type) => {
      if (!Object.hasOwn(typeNames, type))
        throw new DataError(`Unknown JSON value type: ${type}`);
      return typeNames[type];
    })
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
    handle: ({ alias }, { builder, mapper }) =>
      builder.addSQL(
        alias !== undefined ? `${mapper.mapIdentifier(alias)}.value` : 'value',
      ),
  });

export const SQLiteJSONIsTypeProcessor: SQLProcessor<SQLJSONIsType> =
  SQLProcessor({
    canHandle: 'SQL_JSON_IS_TYPE',
    handle: ({ value, types }, context) => {
      if (SQLJSONElement.check(value))
        context.builder.addSQL(
          value.alias !== undefined
            ? `${context.mapper.mapIdentifier(value.alias)}.type`
            : 'type',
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
    else if (SQLPlain.check(json)) builder.addSQL(json.value);
    else throw new DataError('Expected an SQL token built by Dumbo');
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

const addArrayElements = (
  value: SQLJSONValue | SQLJSONAsArray | SQLJSONKnownArray,
  context: SQLProcessorContext,
) => {
  if (SQLJSONKnownArray.check(value)) {
    addDocumentAndPath('json_each', value.value, context);
    return;
  }
  if (SQLJSONAsArray.check(value)) {
    addDocumentAndPath('json_each', value, context);
    return;
  }
  const { builder } = context;
  builder.addSQL('json_each(CASE WHEN ');
  addIsType(value, 'value_type:json:array', context);
  builder.addSQL(' THEN ');
  if (SQLJSONField.check(value)) {
    const { source, path } = value;
    processSQL(source, context);
    builder.addSQL(' END, ');
    SQLiteJSON.addReadPath(path, () => processSQL(source, context), context);
  } else {
    addJSONValue(value, context);
    builder.addSQL(' END');
  }
  builder.addSQL(')');
};

export const SQLiteJSONElementsProcessor: SQLProcessor<SQLJSONElements> =
  SQLProcessor({
    canHandle: 'SQL_JSON_ELEMENTS',
    handle: ({ value, alias, valueColumn }, context) => {
      if (valueColumn !== undefined)
        throw new InvalidOperationError(
          `SQLite cannot rename the value column of JSON elements to "${valueColumn}"`,
        );
      addArrayElements(value, context);
      if (alias !== undefined)
        context.builder.addSQL(` AS ${context.mapper.mapIdentifier(alias)}`);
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
      context.builder.addSQL(`, ${SQLiteJSON.writePaths(path).join(', ')})`);
    },
  });

export const SQLiteJSONSetProcessor: SQLProcessor<SQLJSONSet> = SQLProcessor({
  canHandle: 'SQL_JSON_SET',
  handle: ({ target, path, value }, context) => {
    context.builder.addSQL('json_set(');
    addJSONValue(target, context);
    for (const writePath of SQLiteJSON.writePaths(path)) {
      context.builder.addSQL(`, ${writePath}, `);
      addJSONArgument(value, context);
    }
    context.builder.addSQL(')');
  },
});

export const SQLiteJSONObjectProcessor: SQLProcessor<SQLJSONObject> =
  SQLProcessor({
    canHandle: 'SQL_JSON_OBJECT',
    handle: ({ fields }, context) => {
      context.builder.addSQL('json_object(');
      Object.entries(fields).forEach(([key, value], index) => {
        if (index > 0) context.builder.addSQL(', ');
        context.builder.addSQL(`${SQL.literal(key).value}, `);
        addJSONArgument(value, context);
      });
      context.builder.addSQL(')');
    },
  });

export const SQLiteJSONOfProcessor: SQLProcessor<SQLJSONOf> = SQLProcessor({
  canHandle: 'SQL_JSON_OF',
  handle: ({ value }, context) => {
    if (SQLJSONElement.check(value)) {
      const element =
        value.alias !== undefined
          ? `${context.mapper.mapIdentifier(value.alias)}.`
          : '';
      context.builder.addSQL(`${element}json -> ${element}fullkey`);
      return;
    }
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

export const SQLiteJSONKnownArrayProcessor: SQLProcessor<SQLJSONKnownArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_KNOWN_ARRAY',
    handle: ({ value }, context) => addJSONValue(value, context),
  });

export const SQLiteJSONAsArrayProcessor: SQLProcessor<SQLJSONAsArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_AS_ARRAY',
    handle: ({ value }, context) => {
      context.builder.addSQL('CASE WHEN ');
      addIsType(value, 'value_type:json:array', context);
      context.builder.addSQL(' THEN ');
      addJSONValue(value, context);
      context.builder.addSQL(' ELSE json_array(');
      addJSONText(value, context);
      context.builder.addSQL(') END');
    },
  });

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
      if (typeof by === 'bigint') {
        const { BigInteger, Text } = SQL.column.type;
        const current = SQL`${value}`;
        const whole = SQL.cast(current, BigInteger);
        const amount = SQL`${by}`;
        context.builder.addSQL('CASE WHEN ');
        addIsMissing(value, context);
        processSQL(
          SQL` THEN ${SQL.cast(amount, Text)} WHEN ${SQL.cast(SQL`${whole}`, Text)} = ${SQL.cast(current, Text)} THEN ${SQL.cast(SQL`${whole} + ${SQL.cast(amount, BigInteger)}`, Text)} ELSE ${current} END` as unknown as TokenizedSQL,
          context,
        );
        return;
      }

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

export const SQLiteJSONCoalesceProcessor: SQLProcessor<SQLJSONCoalesce> =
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

export const SQLiteJSONReplaceProcessor: SQLProcessor<SQLJSONReplace> =
  SQLProcessor({
    canHandle: 'SQL_JSON_REPLACE',
    handle: ({ target, path, value }, context) => {
      context.builder.addSQL('json_replace(');
      addJSONValue(target, context);
      for (const writePath of SQLiteJSON.writePaths(path)) {
        context.builder.addSQL(`, ${writePath}, `);
        addJSONArgument(value, context);
      }
      context.builder.addSQL(')');
    },
  });

export const SQLiteJSONPadArrayProcessor: SQLProcessor<SQLJSONPadArray> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PAD_ARRAY',
    handle: ({ value, length: unchecked }, context) => {
      const length = jsonArrayPadLength(unchecked);
      if (length === 0) {
        addJSONValue(value, context);
        return;
      }
      context.builder.addSQL('CASE WHEN ');
      addIsType(value, 'value_type:json:array', context);
      context.builder.addSQL(
        ' THEN (WITH RECURSIVE pad(i) AS (SELECT json_array_length(',
      );
      addJSONValue(value, context);
      context.builder.addSQL(') WHERE json_array_length(');
      addJSONValue(value, context);
      context.builder.addSQL(
        `) < ${length} UNION ALL SELECT i + 1 FROM pad WHERE i + 1 < ${length}) SELECT json_group_array(json(value)) FROM (SELECT json -> fullkey AS value FROM json_each(`,
      );
      addJSONValue(value, context);
      context.builder.addSQL(") UNION ALL SELECT 'null' FROM pad)) ELSE ");
      addJSONValue(value, context);
      context.builder.addSQL(' END');
    },
  });

export const SQLiteJSONWithoutProcessor: SQLProcessor<SQLJSONWithout> =
  SQLProcessor({
    canHandle: 'SQL_JSON_WITHOUT',
    handle: ({ value, key }, context) => {
      const keyPath = SQLiteJSON.path([key]).value;
      if (!SQLiteJSON.isPosition(key)) {
        context.builder.addSQL('json_remove(');
        addJSONValue(value, context);
        context.builder.addSQL(`, ${keyPath})`);
        return;
      }
      context.builder.addSQL('json_remove(json_replace(');
      addJSONValue(value, context);
      context.builder.addSQL(`, '$[${key}]', json('null')), ${keyPath})`);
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
  SQLiteJSONObjectProcessor,
  SQLiteJSONAsArrayProcessor,
  SQLiteJSONKnownArrayProcessor,
  SQLiteJSONAppendProcessor,
  SQLiteJSONIncrementProcessor,
  SQLiteJSONCoalesceProcessor,
  SQLiteJSONReplaceProcessor,
  SQLiteJSONPadArrayProcessor,
  SQLiteJSONWithoutProcessor,
] as const;
