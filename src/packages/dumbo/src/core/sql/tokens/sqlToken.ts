import type { TypeId } from '../../typeId';
import { withProps } from '../../utils/withProps';
import type { TokenizedSQL } from '../tokenizedSQL';
import type {
  AnyColumnTypeToken,
  JSONValueTypeName,
  SQLColumnToken,
} from './columnTokens';
import { isSQLToken, sqlToken } from './sqlTokenFactory';

export type SQLToken<
  TSymbol extends string = string,
  TProps extends Omit<Record<string, unknown>, 'sqlTokenType'> | undefined =
    Omit<Record<string, unknown>, 'sqlTokenType'> | undefined,
> = {
  sqlTokenType: TSymbol;
} & TypeId<'dumbo:SQLToken'> &
  (TProps extends undefined ? void : Omit<TProps, 'sqlTokenType'>);

export type ExtractSQLTokenType<T> = T extends (...args: never[]) => infer R
  ? R extends SQLToken
    ? R
    : never
  : T extends SQLToken
    ? T
    : never;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySQLToken = SQLToken<string, any>;

export const SQLToken = withProps(sqlToken, {
  check: isSQLToken,
});

export type SQLIdentifier = SQLToken<'SQL_IDENTIFIER', { value: string }>;
export const SQLIdentifier = sqlToken<SQLIdentifier, string>(
  'SQL_IDENTIFIER',
  (value) => ({
    value,
  }),
);

export type SQLTableReference = SQLToken<
  'SQL_TABLE_REFERENCE',
  {
    databaseSchemaName: string;
    tableName: string;
  }
>;
export const SQLTableReference = sqlToken<SQLTableReference>(
  'SQL_TABLE_REFERENCE',
);

export const haveSameTableReference = (
  left: SQLTableReference,
  right: SQLTableReference,
): boolean =>
  left.tableName === right.tableName &&
  left.databaseSchemaName === right.databaseSchemaName;

export type SQLCreateTable = SQLToken<
  'SQL_CREATE_TABLE',
  { table: SQLTableReference; columns: ReadonlyArray<SQLColumnToken> }
>;
export const SQLCreateTable = sqlToken<SQLCreateTable>('SQL_CREATE_TABLE');

export type SQLSequenceReference = SQLToken<
  'SQL_SEQUENCE_REFERENCE',
  { databaseSchemaName: string; sequenceName: string }
>;
export const SQLSequenceReference = sqlToken<SQLSequenceReference>(
  'SQL_SEQUENCE_REFERENCE',
);

export type SQLCreateSequence = SQLToken<
  'SQL_CREATE_SEQUENCE',
  {
    sequence: SQLSequenceReference;
    startWith?: number | bigint | undefined;
    incrementBy?: number | bigint | undefined;
  }
>;
export const SQLCreateSequence = sqlToken<SQLCreateSequence>(
  'SQL_CREATE_SEQUENCE',
);

export type SQLNextValue = SQLToken<
  'SQL_NEXT_VALUE',
  { sequence: SQLSequenceReference }
>;
export const SQLNextValue = sqlToken<SQLNextValue>('SQL_NEXT_VALUE');

export type SQLRenameTable = SQLToken<
  'SQL_RENAME_TABLE',
  {
    table: SQLTableReference;
    newTableName: string;
  }
>;
export const SQLRenameTable = sqlToken<SQLRenameTable>('SQL_RENAME_TABLE');

export type SQLIndexReference = SQLToken<
  'SQL_INDEX_REFERENCE',
  {
    databaseSchemaName: string;
    tableName: string;
    indexName: string;
  }
>;
export const SQLIndexReference = sqlToken<SQLIndexReference>(
  'SQL_INDEX_REFERENCE',
);

export type SQLDropIndex = SQLToken<
  'SQL_DROP_INDEX',
  { index: SQLIndexReference }
>;
export const SQLDropIndex = sqlToken<SQLDropIndex>('SQL_DROP_INDEX');

export type SQLRenameIndex = SQLToken<
  'SQL_RENAME_INDEX',
  { index: SQLIndexReference; newIndexName: string }
>;
export const SQLRenameIndex = sqlToken<SQLRenameIndex>('SQL_RENAME_INDEX');

export type SQLCreateSchema = SQLToken<
  'SQL_CREATE_SCHEMA',
  { databaseSchemaName: string }
>;
export const SQLCreateSchema = sqlToken<SQLCreateSchema>('SQL_CREATE_SCHEMA');

export type SQLJSONDocumentIndexTarget = SQLToken<
  'SQL_JSON_DOCUMENT_INDEX_TARGET',
  { columnName: string; isUnique: boolean }
>;
export const SQLJSONDocumentIndexTarget = sqlToken<SQLJSONDocumentIndexTarget>(
  'SQL_JSON_DOCUMENT_INDEX_TARGET',
);

export type SQLCollation = SQLToken<
  'SQL_COLLATION',
  { collation: 'binary' | 'locale'; locale?: string | undefined }
>;
export const SQLCollation = sqlToken<SQLCollation>('SQL_COLLATION');

export type SQLJSONPathTarget = SQLToken<
  'SQL_JSON_PATH_TARGET',
  {
    columnName: string;
    path: readonly string[];
    type?: AnyColumnTypeToken | undefined;
    collation?: SQLCollation | undefined;
  }
>;
export const SQLJSONPathTarget = sqlToken<SQLJSONPathTarget>(
  'SQL_JSON_PATH_TARGET',
);

export type SQLJSONField = SQLToken<
  'SQL_JSON_FIELD',
  {
    source: TokenizedSQL;
    path: readonly string[];
    type?: AnyColumnTypeToken | undefined;
    collation?: SQLCollation | undefined;
  }
>;
export const SQLJSONField = sqlToken<SQLJSONField>('SQL_JSON_FIELD');

export type SQLJSONElement = SQLToken<
  'SQL_JSON_ELEMENT',
  { alias?: string | undefined }
>;
export const SQLJSONElement = sqlToken<SQLJSONElement>('SQL_JSON_ELEMENT');

export type SQLJSONValue = SQLJSONField | SQLJSONElement | TokenizedSQL;

export type SQLJSONIsType = SQLToken<
  'SQL_JSON_IS_TYPE',
  {
    value: SQLJSONValue;
    types: readonly JSONValueTypeName[];
    indexable?: boolean | undefined;
  }
>;
export const SQLJSONIsType = sqlToken<SQLJSONIsType>('SQL_JSON_IS_TYPE');

export type SQLJSONText = SQLToken<
  'SQL_JSON_TEXT',
  { json: string | SQLPlain }
>;
export const SQLJSONText = sqlToken<SQLJSONText>('SQL_JSON_TEXT');

export type SQLJSONMayBeArray = SQLToken<
  'SQL_JSON_MAY_BE_ARRAY',
  { value: SQLJSONValue }
>;
export const SQLJSONMayBeArray = sqlToken<SQLJSONMayBeArray>(
  'SQL_JSON_MAY_BE_ARRAY',
);

export type SQLJSONList = SQLToken<
  'SQL_JSON_LIST',
  { values: readonly unknown[]; alias: string; column: string }
>;
export const SQLJSONList = sqlToken<SQLJSONList>('SQL_JSON_LIST');

export type SQLJSONArrayLength = SQLToken<
  'SQL_JSON_ARRAY_LENGTH',
  { value: SQLJSONValue }
>;
export const SQLJSONArrayLength = sqlToken<SQLJSONArrayLength>(
  'SQL_JSON_ARRAY_LENGTH',
);

export type SQLJSONAsArray = SQLToken<
  'SQL_JSON_AS_ARRAY',
  { value: SQLJSONValue }
>;
export const SQLJSONAsArray = sqlToken<SQLJSONAsArray>('SQL_JSON_AS_ARRAY');

export type SQLJSONKnownArray = SQLToken<
  'SQL_JSON_KNOWN_ARRAY',
  { value: SQLJSONValue }
>;
export const SQLJSONKnownArray = sqlToken<SQLJSONKnownArray>(
  'SQL_JSON_KNOWN_ARRAY',
);

export type SQLJSONElements = SQLToken<
  'SQL_JSON_ELEMENTS',
  {
    value: SQLJSONValue | SQLJSONAsArray | SQLJSONKnownArray;
    alias?: string | undefined;
    valueColumn?: string | undefined;
  }
>;
export const SQLJSONElements = sqlToken<SQLJSONElements>('SQL_JSON_ELEMENTS');

export type SQLJSONContains = SQLToken<
  'SQL_JSON_CONTAINS',
  { source: SQLJSONValue; json: string }
>;
export const SQLJSONContains = sqlToken<SQLJSONContains>('SQL_JSON_CONTAINS');

export type SQLJSONMatchesPath = SQLToken<
  'SQL_JSON_MATCHES_PATH',
  { source: SQLJSONValue; jsonPath: string }
>;
export const SQLJSONMatchesPath = sqlToken<SQLJSONMatchesPath>(
  'SQL_JSON_MATCHES_PATH',
);

export type SQLJSONPathValues = SQLToken<
  'SQL_JSON_PATH_VALUES',
  {
    source: SQLJSONValue;
    jsonPath: string;
    alias: string;
    valueColumn?: string | undefined;
  }
>;
export const SQLJSONPathValues = sqlToken<SQLJSONPathValues>(
  'SQL_JSON_PATH_VALUES',
);

export type SQLJSONMerge = SQLToken<
  'SQL_JSON_MERGE',
  { target: SQLJSONTarget; value: unknown }
>;
export const SQLJSONMerge = sqlToken<SQLJSONMerge>('SQL_JSON_MERGE');

export type SQLJSONRemove = SQLToken<
  'SQL_JSON_REMOVE',
  { target: SQLJSONTarget; path: readonly string[] }
>;
export const SQLJSONRemove = sqlToken<SQLJSONRemove>('SQL_JSON_REMOVE');

export type SQLJSONSet = SQLToken<
  'SQL_JSON_SET',
  { target: SQLJSONTarget; path: readonly string[]; value: unknown }
>;
export const SQLJSONSet = sqlToken<SQLJSONSet>('SQL_JSON_SET');

export type SQLJSONReplace = SQLToken<
  'SQL_JSON_REPLACE',
  { target: SQLJSONTarget; path: readonly string[]; value: unknown }
>;
export const SQLJSONReplace = sqlToken<SQLJSONReplace>('SQL_JSON_REPLACE');

export type SQLJSONChange =
  SQLJSONMerge | SQLJSONRemove | SQLJSONSet | SQLJSONReplace;

export type SQLJSONPadArray = SQLToken<
  'SQL_JSON_PAD_ARRAY',
  { value: SQLJSONValue; length: number }
>;
export const SQLJSONPadArray = sqlToken<SQLJSONPadArray>('SQL_JSON_PAD_ARRAY');

export type SQLJSONWithout = SQLToken<
  'SQL_JSON_WITHOUT',
  { value: SQLJSONValue; key: string }
>;
export const SQLJSONWithout = sqlToken<SQLJSONWithout>('SQL_JSON_WITHOUT');

export type SQLJSONTarget = SQLJSONValue | SQLJSONChange;

export type SQLJSONOf = SQLToken<
  'SQL_JSON_OF',
  { value: TokenizedSQL | SQLJSONElement }
>;
export const SQLJSONOf = sqlToken<SQLJSONOf>('SQL_JSON_OF');

export type SQLJSONObject = SQLToken<
  'SQL_JSON_OBJECT',
  { fields: Readonly<Record<string, unknown>> }
>;
export const SQLJSONObject = sqlToken<SQLJSONObject>('SQL_JSON_OBJECT');

export type SQLJSONAppend = SQLToken<
  'SQL_JSON_APPEND',
  { array: SQLJSONValue; value: unknown }
>;
export const SQLJSONAppend = sqlToken<SQLJSONAppend>('SQL_JSON_APPEND');

export type SQLJSONIncrement = SQLToken<
  'SQL_JSON_INCREMENT',
  { value: SQLJSONValue; by: number | bigint }
>;
export const SQLJSONIncrement =
  sqlToken<SQLJSONIncrement>('SQL_JSON_INCREMENT');

export type SQLCast = SQLToken<
  'SQL_CAST',
  { value: TokenizedSQL | AnySQLToken; type: AnyColumnTypeToken }
>;
export const SQLCast = sqlToken<SQLCast>('SQL_CAST');

export type SQLLike = SQLToken<
  'SQL_LIKE',
  { value: TokenizedSQL | AnySQLToken; patterns: readonly string[] }
>;
export const SQLLike = sqlToken<SQLLike>('SQL_LIKE');

export type SQLJSONCoalesce = SQLToken<
  'SQL_JSON_COALESCE',
  { value: SQLJSONValue; fallback: unknown }
>;
export const SQLJSONCoalesce = sqlToken<SQLJSONCoalesce>('SQL_JSON_COALESCE');

export type SQLImmutableTimestampFunctions =
  SQLToken<'SQL_IMMUTABLE_TIMESTAMP_FUNCTIONS'>;
export const SQLImmutableTimestampFunctions =
  sqlToken<SQLImmutableTimestampFunctions>('SQL_IMMUTABLE_TIMESTAMP_FUNCTIONS');

export type SQLPlain = SQLToken<'SQL_RAW', { value: string }>;
export const SQLPlain = sqlToken<SQLPlain, string>('SQL_RAW', (value) => ({
  value,
}));

export type SQLLiteral = SQLToken<'SQL_LITERAL', { value: unknown }>;
export const SQLLiteral = sqlToken<SQLLiteral, unknown>(
  'SQL_LITERAL',
  (value) => ({
    value,
  }),
);

export type SQLArrayMode = 'params' | 'native';

export type SQLArray = SQLToken<
  'SQL_ARRAY',
  { value: unknown[]; mode?: SQLArrayMode }
>;

export const SQLArray = sqlToken<
  SQLArray,
  unknown[] | { value: unknown[]; mode?: SQLArrayMode }
>('SQL_ARRAY', (input) => {
  if (Array.isArray(input)) {
    return { value: input };
  }
  return input.mode !== undefined
    ? { value: input.value, mode: input.mode }
    : { value: input.value };
});

export type SQLIn = SQLToken<
  'SQL_IN',
  {
    column: SQLIdentifier | SQLJSONField | SQLJSONElement;
    values: SQLArray | SQLJSONList;
    mode?: SQLArrayMode;
  }
>;

export const SQLIn = sqlToken<
  SQLIn,
  {
    column: string | SQLJSONField | SQLJSONElement;
    values: unknown[] | SQLJSONList;
    mode?: SQLArrayMode;
  }
>('SQL_IN', ({ column, values, mode }) => {
  const token = {
    column: typeof column === 'string' ? SQLIdentifier.from(column) : column,
    values: Array.isArray(values) ? SQLArray.from(values) : values,
  };
  return mode !== undefined ? { ...token, mode } : token;
});

export type SQLDefaultTokens = SQLIdentifier | SQLPlain | SQLLiteral | SQLArray;
export type SQLDefaultTokensTypes = SQLDefaultTokens['sqlTokenType'];
