import {
  InvalidOperationError,
  isTokenizedSQL,
  mapDefaultSQLColumnProcessors,
  processSQL,
  processSQLToken,
  SQLProcessor,
  type SQLCast,
  type SQLLike,
  type DefaultSQLColumnProcessors,
  type DefaultSQLColumnToken,
  type SQLProcessorContext,
} from '../../../../../core';

const mapColumnType = (
  token: DefaultSQLColumnToken,
  { builder }: SQLProcessorContext,
): void => {
  let columnSQL: string;
  const { sqlTokenType } = token;
  switch (sqlTokenType) {
    case 'SQL_COLUMN_AUTO_INCREMENT':
      columnSQL = `INTEGER ${token.primaryKey ? 'PRIMARY KEY' : ''} AUTOINCREMENT`;
      break;
    case 'SQL_COLUMN_BIGINT':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_BOOLEAN':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_DOUBLE':
      columnSQL = 'REAL';
      break;
    case 'SQL_COLUMN_SERIAL':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_INTEGER':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_NUMERIC':
      columnSQL = 'NUMERIC';
      break;
    case 'SQL_COLUMN_JSON':
      columnSQL = 'TEXT';
      break;
    case 'SQL_COLUMN_JSONB':
      columnSQL = 'BLOB';
      break;
    case 'SQL_COLUMN_BIGSERIAL':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_TIMESTAMP':
      columnSQL = 'DATETIME';
      break;
    case 'SQL_COLUMN_TIMESTAMPTZ':
      columnSQL = 'DATETIME';
      break;
    case 'SQL_COLUMN_TEXT':
      columnSQL = 'TEXT';
      break;
    case 'SQL_COLUMN_VARCHAR':
      columnSQL =
        typeof token.length === 'number'
          ? `VARCHAR (${token.length})`
          : 'VARCHAR';
      break;
    default: {
      const exhaustiveCheck: never = sqlTokenType;
      throw new InvalidOperationError(
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        `Unknown column type: ${exhaustiveCheck}`,
      );
    }
  }
  builder.addSQL(columnSQL);
};

export const sqliteColumnProcessors: DefaultSQLColumnProcessors =
  mapDefaultSQLColumnProcessors(mapColumnType);

export const SQLiteCastProcessor: SQLProcessor<SQLCast> = SQLProcessor({
  canHandle: 'SQL_CAST',
  handle: ({ value, type }, context) => {
    context.builder.addSQL('CAST(');
    if (isTokenizedSQL(value)) processSQL(value, context);
    else processSQLToken(value, context);
    context.builder.addSQL(' AS ');
    processSQLToken(type, context);
    context.builder.addSQL(')');
  },
});

export const SQLiteLikeProcessor: SQLProcessor<SQLLike> = SQLProcessor({
  canHandle: 'SQL_LIKE',
  handle: ({ value, patterns }, context) => {
    if (patterns.length > 1) context.builder.addSQL('(');
    patterns.forEach((pattern, index) => {
      if (index > 0) context.builder.addSQL(' OR ');
      if (isTokenizedSQL(value)) processSQL(value, context);
      else processSQLToken(value, context);
      context.builder.addSQL(' LIKE ');
      context.builder.addParam(pattern);
      context.builder.addSQL(" ESCAPE '\\'");
    });
    if (patterns.length > 1) context.builder.addSQL(')');
  },
});
