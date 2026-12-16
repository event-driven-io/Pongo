import { DataError, InvalidOperationError } from '../errors';
import { JSONSerializer } from '../serializer';
import { withProps } from '../utils/withProps';
import type { SQLFormatter } from './formatters';
import { describeSQL, formatSQL, type FormatSQLOptions } from './formatters';
import { jsonArrayPadLength, jsonPathParts } from './jsonPathLimits';
import type { ParametrizedSQL } from './parametrizedSQL';
import { isTokenizedSQL, TokenizedSQL } from './tokenizedSQL';
import { TokenizedSQLTypeId } from './tokenizedSQL/tokenizedSQLTypeId';
import {
  SQLArray,
  SQLCollation,
  SQLColumnToken,
  SQLColumnTypeTokensFactory,
  SQLIdentifier,
  SQLIn,
  SQLJSONArrayLength,
  SQLJSONContains,
  SQLJSONElement,
  SQLJSONElements,
  SQLJSONField,
  SQLJSONIsType,
  SQLJSONList,
  SQLJSONMatchesPath,
  SQLJSONMayBeArray,
  SQLJSONText,
  SQLJSONPathValues,
  SQLJSONMerge,
  SQLJSONRemove,
  SQLJSONSet,
  SQLJSONOf,
  SQLJSONObject,
  SQLJSONAppend,
  SQLJSONAsArray,
  SQLJSONKnownArray,
  SQLJSONIncrement,
  SQLJSONCoalesce,
  SQLJSONReplace,
  SQLJSONPadArray,
  SQLJSONWithout,
  SQLCast,
  SQLLike,
  type AnySQLToken,
  SQLPlain,
  SQLToken,
  type AnyColumnTypeToken,
  type JSONValueTypeName,
  type SQLJSONValue,
  type SQLJSONChange,
  type SQLJSONTarget,
  type SQLArrayMode,
} from './tokens';

type JSONValue = SQLJSONField | SQLJSONElement | SQL;

type JSONTarget = JSONValue | SQLJSONChange;

export type JSONFieldOptions = Readonly<{
  type?: AnyColumnTypeToken | undefined;
  collation?: SQLCollation | undefined;
}>;

/** A tokenized SQL statement created with the {@link SQL} template tag. */
export type SQL = string & { __brand: 'sql' };

export type SQLTag = {
  /**
   * Creates a tokenized SQL statement.
   *
   * Interpolated values are treated as bound parameters by default. Use the
   * helper methods on `SQL` for SQL syntax that cannot be represented as a bound
   * parameter, such as identifiers or trusted raw fragments.
   */
  (strings: TemplateStringsArray, ...values: unknown[]): SQL;

  /** Empty SQL statement used when optional query fragments are absent. */
  EMPTY: SQL;

  /** Concatenates SQL fragments without adding a separator. */
  concat: (...sqls: SQL[]) => SQL;

  /**
   * Merges SQL fragments, skipping empty fragments and inserting a separator
   * between non-empty fragments.
   */
  merge: (sqls: SQL[], separator?: string) => SQL;

  /** Formats SQL into a parametrized query and params using the selected formatter. */
  format: (
    sql: SQL | SQL[],
    formatter: SQLFormatter,
    options?: FormatSQLOptions,
  ) => ParametrizedSQL;

  /** Formats SQL into a readable SQL string for diagnostics and migrations. */
  describe: (
    sql: SQL | SQL[],
    formatter: SQLFormatter,
    options?: FormatSQLOptions,
  ) => string;

  /** Creates a SQL `IN`/native-array token for the provided column and values. */
  in: (
    column: string | SQLJSONField | SQLJSONElement,
    values: unknown[] | SQLJSONList,
    options?: { mode?: SQLArrayMode },
  ) => SQLIn;

  /** Creates an array token that formatters can render as native or expanded params. */
  array: (values: unknown[], options?: { mode?: SQLArrayMode }) => SQLArray;

  /** Converts a value to the given column type. */
  cast: (value: SQL | AnySQLToken, type: AnyColumnTypeToken) => SQLCast;

  /**
   * Matches text against a LIKE pattern, or against any of several patterns.
   * A backslash escapes `%`, `_` and itself.
   */
  like: (
    value: SQL | AnySQLToken,
    patterns: string | readonly string[],
  ) => SQLLike;

  /** Creates a SQL identifier token, quoting it when required by SQL rules. */
  identifier: typeof SQLIdentifier.from;

  /**
   * Creates a trusted raw SQL fragment.
   *
   * This does not quote, escape, or bind the value. Prefer bound parameters for
   * data values, `SQL.identifier` for identifiers, and `SQL.literal` only when
   * SQL syntax requires an inline value literal.
   */
  plain: typeof SQLPlain.from;

  /**
   * Creates an inline SQL value literal.
   *
   * Use this for SQL syntax positions that cannot use bound parameters. Data
   * values in ordinary queries should stay as template interpolations.
   */
  literal: (value: string) => SQLPlain;

  /** Type guards and helpers for SQL tokens. */
  check: {
    isSQL: (value: unknown) => value is SQL;
    isTokenizedSQL: (value: unknown) => value is TokenizedSQL;
    isEmpty: (sql: SQL) => boolean;
    isIdentifier: typeof SQLIdentifier.check;
    isPlain: typeof SQLPlain.check;
    isSQLIn: typeof SQLIn.check;
  };

  /** Collations that decide how text values compare and sort. */
  collation: {
    /** Compares text byte by byte, like MongoDB's `simple` collation. */
    Binary: SQLCollation;
    /** Compares text with the rules of a language, such as `fr` or `en-US`. */
    Locale: (locale: string) => SQLCollation;
  };

  /** JSON values stored in columns. */
  json: {
    /**
     * Reads the value at a path of a JSON column or expression. A field read
     * with the same options as a JSON path index renders the expression that
     * index stores, so the database can use it.
     */
    field: (
      source: string | SQL,
      path: string | readonly string[],
      options?: JSONFieldOptions,
    ) => SQLJSONField;
    /** Refers to the current element of the rows listed by `elements`. */
    element: (alias?: string) => SQLJSONElement;
    /** JSON text, bound as a parameter, or inlined when given as `SQL.literal`. */
    value: (json: string | SQLPlain) => SQLJSONText;
    /**
     * Checks that a JSON value has one of the given JSON types. With
     * `indexable`, the check compares the value itself, so an index on it can
     * answer; only type sets the database can select that way are accepted.
     */
    isType: (
      value: JSONValue,
      types: JSONValueTypeName | readonly JSONValueTypeName[],
      options?: Readonly<{ indexable?: boolean }>,
    ) => SQLJSONIsType;
    /** Keeps values whose text form may be a JSON array, so an index can answer. */
    mayBeArray: (value: JSONValue) => SQLJSONMayBeArray;
    /**
     * Binds JSON values once as a row source, so `SQL.in` checks can refer to
     * them by name. PostgreSQL only.
     */
    list: (
      values: readonly unknown[],
      options: Readonly<{ alias: string; column: string }>,
    ) => SQLJSONList;
    /** Counts the elements of a JSON array. */
    arrayLength: (value: JSONValue) => SQLJSONArrayLength;
    /** Wraps a JSON value that is not an array in a one-element array. */
    asArray: (value: JSONValue) => SQLJSONAsArray;
    /** Marks a JSON value that is always an array, so `elements` lists it without checking its type. */
    knownArray: (value: JSONValue) => SQLJSONKnownArray;
    /** Lists the elements of a JSON array as rows; a value that is not an array lists none. */
    elements: (
      value: JSONValue | SQLJSONAsArray | SQLJSONKnownArray,
      options?: Readonly<{ alias?: string; valueColumn?: string }>,
    ) => SQLJSONElements;
    /** Checks that a JSON document contains the given JSON text. PostgreSQL only. */
    contains: (source: string | JSONValue, json: string) => SQLJSONContains;
    /** Checks that a JSON path finds a value. PostgreSQL only. */
    matchesPath: (
      source: string | JSONValue,
      jsonPath: string,
    ) => SQLJSONMatchesPath;
    /** Lists the values a JSON path finds as rows. PostgreSQL only. */
    pathValues: (
      source: string | JSONValue,
      jsonPath: string,
      options: Readonly<{ alias: string; valueColumn?: string }>,
    ) => SQLJSONPathValues;
    /**
     * Splits a dotted field path into its parts; an array of parts is taken as
     * it is. Throws a `DataError` for a path past `JSONPathLimits`.
     */
    pathParts: (path: string | readonly string[]) => readonly string[];
    /** Writes a field path as SQL/JSON path text, such as `$."a"."b"`. */
    path: (path: string | readonly string[]) => string;
    /**
     * Merges the fields of the given object into a document. Plain values are
     * bound as JSON; SQL and tokens are used as they are.
     */
    merge: (target: string | JSONTarget, value: unknown) => SQLJSONMerge;
    /** Removes the field at a path from a document. */
    remove: (
      target: string | JSONTarget,
      path: string | readonly string[],
    ) => SQLJSONRemove;
    /**
     * Sets the value at a path of a document, creating a missing field. Plain
     * values are bound as JSON; SQL and tokens are used as they are.
     */
    set: (
      target: string | JSONTarget,
      path: string | readonly string[],
      value: unknown,
    ) => SQLJSONSet;
    /** Turns an SQL value into a JSON value. */
    of: (value: SQL | SQLJSONElement) => SQLJSONOf;
    /**
     * Builds a JSON object from the given fields. Plain values are bound as
     * JSON; SQL and tokens are used as they are.
     */
    object: (fields: Readonly<Record<string, unknown>>) => SQLJSONObject;
    /**
     * Adds a value to the end of an array, starting an array when there is
     * none. Plain values are bound as JSON; SQL and tokens are used as they are.
     */
    append: (array: JSONValue, value: unknown) => SQLJSONAppend;
    /**
     * Adds a number to a JSON number, starting from it when the value is
     * missing. Other values are kept as they are.
     */
    increment: (value: JSONValue, by: number | bigint) => SQLJSONIncrement;
    /**
     * Falls back to a value when a JSON value is missing. Plain values are bound
     * as JSON; SQL and tokens are used as they are.
     */
    coalesce: (value: JSONValue, fallback: unknown) => SQLJSONCoalesce;
    /**
     * Replaces the value at a path that already exists. A missing path, or a
     * missing new value, leaves the document unchanged. Plain values are bound
     * as JSON; SQL and tokens are used as they are.
     */
    replace: (
      target: string | JSONTarget,
      path: string | readonly string[],
      value: unknown,
    ) => SQLJSONReplace;
    /**
     * Adds nulls to the end of an array until it has the given length, at most
     * `JSONPathLimits.maxArrayPosition`. Other values are kept as they are.
     */
    padArray: (value: JSONValue, length: number) => SQLJSONPadArray;
    /** Drops a field from an object; in an array, the element at that position becomes null. */
    without: (value: JSONValue, key: string) => SQLJSONWithout;
  };

  /** Creates a schema column token for SQL generation. */
  column: typeof SQLColumnToken.from & {
    /** Column type token factory. */
    type: typeof SQLColumnTypeTokensFactory;
  };
};

const createSQL = (
  strings: TemplateStringsArray,
  ...values: unknown[]
): SQL => {
  const parametrized = TokenizedSQL(strings, values);
  return parametrized as unknown as SQL;
};

/**
 * Creates SQL by interpolating values directly into the statement.
 *
 * Prefer {@link SQL} for query execution. `RawSQL` is for trusted SQL text that
 * is already safe to inline.
 */
export function RawSQL(
  strings: TemplateStringsArray,
  ...values: unknown[]
): SQL {
  let result = '';
  for (let i = 0; i < strings.length; i++) {
    result += strings[i];
    if (i < values.length) {
      result += String(values[i]);
    }
  }

  return TokenizedSQLTypeId.from({
    __brand: 'tokenized-sql',
    sqlChunks: [result],
    sqlTokens: [],
  }) as unknown as SQL;
}

/** Returns true when the value is a tokenized SQL statement. */
export const isSQL = (value: unknown): value is SQL => {
  if (value === undefined || value === null) {
    return false;
  }

  return isTokenizedSQL(value);
};

const emptySQL = /* @__PURE__ */ TokenizedSQLTypeId.from({
  __brand: 'tokenized-sql',
  sqlChunks: [''],
  sqlTokens: [],
}) as unknown as SQL;

const mergeSQL = (sqls: SQL[], separator: string = ' '): SQL => {
  if (!sqls.every(isTokenizedSQL))
    throw new DataError('Expected SQL built by Dumbo');

  const parametrized = sqls
    .filter((sql) => !isEmpty(sql))
    .map((sql) => sql as unknown as TokenizedSQL);

  const params = parametrized.flatMap((p) => p.sqlTokens);
  const sqlChunks = parametrized.flatMap((p, i) =>
    i == parametrized.length - 1 || separator === ''
      ? p.sqlChunks
      : [...p.sqlChunks, separator],
  );

  const merged: TokenizedSQL =
    sqlChunks.length > 0
      ? TokenizedSQLTypeId.from({
          __brand: 'tokenized-sql',
          sqlChunks: sqlChunks,
          sqlTokens: params,
        })
      : TokenizedSQL.empty;

  return merged as unknown as SQL;
};

const concatSQL = (...sqls: SQL[]): SQL => mergeSQL(sqls, '');

const literal = (value: string): SQLPlain =>
  SQLPlain.from(`'${value.replace(/'/g, "''")}'`);

const isEmpty = (sql: SQL): boolean => {
  if (isTokenizedSQL(sql)) {
    const parametrized = sql as unknown as TokenizedSQL;
    return (
      parametrized.sqlChunks.every((chunk) => chunk.trim() === '') &&
      parametrized.sqlTokens.length === 0
    );
  }

  return false;
};

const jsonValue = (value: SQLJSONField | SQLJSONElement | SQL): SQLJSONValue =>
  isTokenizedSQL(value) ? value : (value as SQLJSONField | SQLJSONElement);

const jsonSource = (
  source: string | SQLJSONField | SQLJSONElement | SQL,
): SQLJSONValue =>
  typeof source === 'string' && !isTokenizedSQL(source)
    ? (createSQL`${SQLIdentifier.from(source)}` as unknown as TokenizedSQL)
    : jsonValue(source as SQLJSONField | SQLJSONElement | SQL);

const jsonTarget = (target: string | JSONTarget): SQLJSONTarget =>
  SQLToken.check(target) ? target : jsonSource(target);

const columnFactory = withProps(
  (input: Parameters<typeof SQLColumnToken.from>[0]): SQLColumnToken =>
    SQLColumnToken.from(input),
  { type: SQLColumnTypeTokensFactory },
);

export const SQL: SQLTag = withProps(createSQL, {
  EMPTY: emptySQL,
  concat: concatSQL,
  merge: mergeSQL,
  format: (
    sql: SQL | SQL[],
    formatter: SQLFormatter,
    options?: FormatSQLOptions,
  ): ParametrizedSQL =>
    formatSQL(sql, formatter, options?.serializer ?? JSONSerializer, options),
  describe: (
    sql: SQL | SQL[],
    formatter: SQLFormatter,
    options?: FormatSQLOptions,
  ): string =>
    describeSQL(sql, formatter, options?.serializer ?? JSONSerializer, options),
  in: (
    column: string | SQLJSONField | SQLJSONElement,
    values: unknown[] | SQLJSONList,
    options?: { mode?: SQLArrayMode },
  ): SQLIn => {
    if (!Array.isArray(values) && !SQLJSONList.check(values))
      throw new DataError(
        'IN values must be an array or a JSON list built by Dumbo',
      );
    return options?.mode
      ? SQLIn.from({ column, values, mode: options.mode })
      : SQLIn.from({ column, values });
  },
  array: (values: unknown[], options?: { mode?: SQLArrayMode }): SQLArray =>
    SQLArray.from(
      options?.mode ? { value: values, mode: options.mode } : values,
    ),
  cast: (value: SQL | AnySQLToken, type: AnyColumnTypeToken): SQLCast =>
    SQLCast.from({ value: value as TokenizedSQL | AnySQLToken, type }),
  like: (
    value: SQL | AnySQLToken,
    patterns: string | readonly string[],
  ): SQLLike =>
    SQLLike.from({
      value: value as TokenizedSQL | AnySQLToken,
      patterns: typeof patterns === 'string' ? [patterns] : patterns,
    }),
  identifier: (value: string): SQLIdentifier => SQLIdentifier.from(value),
  plain: (value: string): SQLPlain => SQLPlain.from(value),
  literal,
  check: {
    isSQL,
    isTokenizedSQL: (value: unknown): value is TokenizedSQL =>
      isTokenizedSQL(value),
    isEmpty,
    isIdentifier: (value: unknown): value is SQLIdentifier =>
      SQLIdentifier.check(value),
    isPlain: (value: unknown): value is SQLPlain => SQLPlain.check(value),
    isSQLIn: (value: unknown): value is SQLIn => SQLIn.check(value),
  },
  collation: {
    get Binary() {
      return SQLCollation.from({ collation: 'binary' });
    },
    Locale: (locale: string): SQLCollation =>
      SQLCollation.from({ collation: 'locale', locale }),
  },
  json: {
    field: (
      source: string | SQL,
      path: string | readonly string[],
      options: JSONFieldOptions = {},
    ): SQLJSONField =>
      SQLJSONField.from({
        source: (typeof source === 'string'
          ? createSQL`${SQLIdentifier.from(source)}`
          : source) as unknown as TokenizedSQL,
        path: jsonPathParts(path),
        type: options.type,
        collation: options.collation,
      }),
    element: (alias?: string): SQLJSONElement => SQLJSONElement.from({ alias }),
    value: (json: string | SQLPlain): SQLJSONText => SQLJSONText.from({ json }),
    isType: (
      value: JSONValue,
      types: JSONValueTypeName | readonly JSONValueTypeName[],
      options: Readonly<{ indexable?: boolean }> = {},
    ): SQLJSONIsType =>
      SQLJSONIsType.from({
        value: jsonValue(value),
        types: typeof types === 'string' ? [types] : types,
        indexable: options.indexable,
      }),
    mayBeArray: (value: JSONValue): SQLJSONMayBeArray =>
      SQLJSONMayBeArray.from({ value: jsonValue(value) }),
    list: (
      values: readonly unknown[],
      options: Readonly<{ alias: string; column: string }>,
    ): SQLJSONList => SQLJSONList.from({ values, ...options }),
    arrayLength: (value: JSONValue): SQLJSONArrayLength =>
      SQLJSONArrayLength.from({ value: jsonValue(value) }),
    asArray: (value: JSONValue): SQLJSONAsArray =>
      SQLJSONAsArray.from({ value: jsonValue(value) }),
    knownArray: (value: JSONValue): SQLJSONKnownArray =>
      SQLJSONKnownArray.from({ value: jsonValue(value) }),
    elements: (
      value: JSONValue | SQLJSONAsArray | SQLJSONKnownArray,
      options: Readonly<{ alias?: string; valueColumn?: string }> = {},
    ): SQLJSONElements =>
      SQLJSONElements.from({
        value:
          SQLJSONAsArray.check(value) || SQLJSONKnownArray.check(value)
            ? value
            : jsonValue(value),
        alias: options.alias,
        valueColumn: options.valueColumn,
      }),
    contains: (source: string | JSONValue, json: string): SQLJSONContains =>
      SQLJSONContains.from({ source: jsonSource(source), json }),
    matchesPath: (
      source: string | JSONValue,
      jsonPath: string,
    ): SQLJSONMatchesPath =>
      SQLJSONMatchesPath.from({ source: jsonSource(source), jsonPath }),
    pathValues: (
      source: string | JSONValue,
      jsonPath: string,
      options: Readonly<{ alias: string; valueColumn?: string }>,
    ): SQLJSONPathValues =>
      SQLJSONPathValues.from({
        source: jsonSource(source),
        jsonPath,
        alias: options.alias,
        valueColumn: options.valueColumn,
      }),
    pathParts: jsonPathParts,
    path: (path: string | readonly string[]): string =>
      '$' +
      jsonPathParts(path)
        .map((part) => `.${JSON.stringify(part)}`)
        .join(''),
    merge: (target: string | JSONTarget, value: unknown): SQLJSONMerge =>
      SQLJSONMerge.from({ target: jsonTarget(target), value }),
    remove: (
      target: string | JSONTarget,
      path: string | readonly string[],
    ): SQLJSONRemove =>
      SQLJSONRemove.from({
        target: jsonTarget(target),
        path: jsonPathParts(path),
      }),
    set: (
      target: string | JSONTarget,
      path: string | readonly string[],
      value: unknown,
    ): SQLJSONSet =>
      SQLJSONSet.from({
        target: jsonTarget(target),
        path: jsonPathParts(path),
        value,
      }),
    of: (value: SQL | SQLJSONElement): SQLJSONOf =>
      SQLJSONOf.from({
        value: SQLJSONElement.check(value)
          ? value
          : (value as unknown as TokenizedSQL),
      }),
    object: (fields: Readonly<Record<string, unknown>>): SQLJSONObject =>
      SQLJSONObject.from({ fields }),
    append: (array: JSONValue, value: unknown): SQLJSONAppend =>
      SQLJSONAppend.from({ array: jsonValue(array), value }),
    increment: (value: JSONValue, by: number | bigint): SQLJSONIncrement =>
      SQLJSONIncrement.from({ value: jsonValue(value), by }),
    coalesce: (value: JSONValue, fallback: unknown): SQLJSONCoalesce =>
      SQLJSONCoalesce.from({ value: jsonValue(value), fallback }),
    replace: (
      target: string | JSONTarget,
      path: string | readonly string[],
      value: unknown,
    ): SQLJSONReplace =>
      SQLJSONReplace.from({
        target: jsonTarget(target),
        path: jsonPathParts(path),
        value,
      }),
    padArray: (value: JSONValue, length: number): SQLJSONPadArray => {
      if (!Number.isInteger(length) || length < 0)
        throw new InvalidOperationError(
          `Array length must be a non-negative integer, got ${length}`,
        );
      return SQLJSONPadArray.from({
        value: jsonValue(value),
        length: jsonArrayPadLength(length),
      });
    },
    without: (value: JSONValue, key: string): SQLJSONWithout =>
      SQLJSONWithout.from({ value: jsonValue(value), key }),
  },
  column: columnFactory,
});
