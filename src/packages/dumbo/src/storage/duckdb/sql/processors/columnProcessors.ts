import {
  AutoIncrementSQLColumnToken,
  BigSerialToken,
  InvalidOperationError,
  isTokenizedSQL,
  mapDefaultSQLColumnProcessors,
  processSQL,
  processSQLToken,
  SerialToken,
  SQLProcessor,
  type AnyColumnTypeToken,
  type DefaultSQLColumnProcessors,
  type DefaultSQLColumnToken,
  type SQLCast,
  type SQLLike,
  type SQLProcessorContext,
} from '../../../../core';

export const sequenceColumnType = (
  type: AnyColumnTypeToken | string,
): 'INTEGER' | 'BIGINT' | undefined => {
  if (AutoIncrementSQLColumnToken.check(type))
    return type.bigint ? 'BIGINT' : 'INTEGER';
  if (SerialToken.check(type)) return 'INTEGER';
  if (BigSerialToken.check(type)) return 'BIGINT';
  return undefined;
};

const mapColumnType = (
  token: DefaultSQLColumnToken,
  { builder }: SQLProcessorContext,
): void => {
  let columnSQL: string;
  const { sqlTokenType } = token;
  switch (sqlTokenType) {
    case 'SQL_COLUMN_AUTO_INCREMENT':
    case 'SQL_COLUMN_SERIAL':
    case 'SQL_COLUMN_BIGSERIAL':
      throw new InvalidOperationError(
        `DuckDB has no ${sqlTokenType.replace('SQL_COLUMN_', '')} type. Declare the column in a table component, or create a sequence and use DEFAULT nextval('sequence_name')`,
      );
    case 'SQL_COLUMN_BIGINT':
      columnSQL = 'BIGINT';
      break;
    case 'SQL_COLUMN_BOOLEAN':
      columnSQL = 'BOOLEAN';
      break;
    case 'SQL_COLUMN_DOUBLE':
      columnSQL = 'DOUBLE';
      break;
    case 'SQL_COLUMN_INTEGER':
      columnSQL = 'INTEGER';
      break;
    case 'SQL_COLUMN_NUMERIC':
      columnSQL = 'NUMERIC';
      break;
    case 'SQL_COLUMN_JSON':
    case 'SQL_COLUMN_JSONB':
      columnSQL = 'JSON';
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

export const duckdbColumnProcessors: DefaultSQLColumnProcessors =
  mapDefaultSQLColumnProcessors(mapColumnType);

export const DuckDBCastProcessor: SQLProcessor<SQLCast> = SQLProcessor({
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

export const DuckDBLikeProcessor: SQLProcessor<SQLLike> = SQLProcessor({
  canHandle: 'SQL_LIKE',
  handle: ({ value, patterns }, context) => {
    context.builder.addSQL('(');
    patterns.forEach((pattern, index) => {
      if (index > 0) context.builder.addSQL(' OR ');
      if (isTokenizedSQL(value)) processSQL(value, context);
      else processSQLToken(value, context);
      context.builder.addSQL(' LIKE ');
      context.builder.addParam(pattern);
      context.builder.addSQL(" ESCAPE '\\'");
    });
    context.builder.addSQL(')');
  },
});
