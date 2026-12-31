import {
  mapDefaultColumnType,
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
  switch (token.sqlTokenType) {
    case 'SQL_COLUMN_AUTO_INCREMENT':
      columnSQL = `${token.bigint ? 'BIGSERIAL' : 'SERIAL'} ${token.primaryKey ? 'PRIMARY KEY' : ''}`;
      break;
    case 'SQL_COLUMN_DOUBLE':
      columnSQL = 'DOUBLE PRECISION';
      break;
    case 'SQL_COLUMN_SERIAL':
      columnSQL = 'SERIAL';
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
    default:
      columnSQL = mapDefaultColumnType(token);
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
