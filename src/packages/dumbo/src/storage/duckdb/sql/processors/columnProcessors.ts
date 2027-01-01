import {
  AutoIncrementSQLColumnToken,
  BigSerialToken,
  mapDefaultColumnType,
  InvalidOperationError,
  mapDefaultSQLColumnProcessors,
  SerialToken,
  type AnyColumnTypeToken,
  type DefaultSQLColumnProcessors,
  type DefaultSQLColumnToken,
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
  switch (token.sqlTokenType) {
    case 'SQL_COLUMN_AUTO_INCREMENT':
    case 'SQL_COLUMN_SERIAL':
    case 'SQL_COLUMN_BIGSERIAL':
      throw new InvalidOperationError(
        `DuckDB has no ${token.sqlTokenType.replace('SQL_COLUMN_', '')} type. Declare the column in a table component, or create a sequence and use DEFAULT nextval('sequence_name')`,
      );
    case 'SQL_COLUMN_DOUBLE':
      columnSQL = 'DOUBLE';
      break;
    case 'SQL_COLUMN_JSON':
    case 'SQL_COLUMN_JSONB':
      columnSQL = 'JSON';
      break;
    default:
      columnSQL = mapDefaultColumnType(token);
  }
  builder.addSQL(columnSQL);
};

export const duckdbColumnProcessors: DefaultSQLColumnProcessors =
  mapDefaultSQLColumnProcessors(mapColumnType);
