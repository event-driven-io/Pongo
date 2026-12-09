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
      columnSQL = `${token.bigint ? 'BIGSERIAL' : 'SERIAL'} ${token.primaryKey ? 'PRIMARY KEY' : ''}`;
      break;
    case 'SQL_COLUMN_BIGINT':
      columnSQL = 'BIGINT';
      break;
    case 'SQL_COLUMN_BOOLEAN':
      columnSQL = 'BOOLEAN';
      break;
    case 'SQL_COLUMN_DOUBLE':
      columnSQL = 'DOUBLE PRECISION';
      break;
    case 'SQL_COLUMN_SERIAL':
      columnSQL = 'SERIAL';
      break;
    case 'SQL_COLUMN_INTEGER':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_NUMERIC':
      columnSQL = 'NUMERIC';
      break;
    case 'SQL_COLUMN_JSON':
      columnSQL = 'JSONB';
      break;
    case 'SQL_COLUMN_JSONB':
      columnSQL = 'JSONB';
      break;
    case 'SQL_COLUMN_BIGSERIAL':
      columnSQL = 'BIGSERIAL';
      break;
    case 'SQL_COLUMN_TIMESTAMP':
      columnSQL = 'TIMESTAMP';
      break;
    case 'SQL_COLUMN_TIMESTAMPTZ':
      columnSQL = 'TIMESTAMPTZ';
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

export const postgreSQLColumnProcessors: DefaultSQLColumnProcessors =
  mapDefaultSQLColumnProcessors(mapColumnType);

export const PostgreSQLCastProcessor: SQLProcessor<SQLCast> = SQLProcessor({
  canHandle: 'SQL_CAST',
  handle: ({ value, type }, context) => {
    context.builder.addSQL('(');
    if (isTokenizedSQL(value)) processSQL(value, context);
    else processSQLToken(value, context);
    context.builder.addSQL(')::');
    processSQLToken(type, context);
  },
});

export const PostgreSQLLikeProcessor: SQLProcessor<SQLLike> = SQLProcessor({
  canHandle: 'SQL_LIKE',
  handle: ({ value, patterns }, context) => {
    if (isTokenizedSQL(value)) processSQL(value, context);
    else processSQLToken(value, context);
    if (patterns.length === 1) {
      context.builder.addSQL(' LIKE ');
      context.builder.addParam(patterns[0]);
      return;
    }
    context.builder.addSQL(' LIKE ANY (');
    context.builder.addParam(patterns);
    context.builder.addSQL('::text[])');
  },
});
