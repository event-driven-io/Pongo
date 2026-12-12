import type {
  DbSQLExecutor,
  JSONSerializer,
  SQLExecutorTypes,
} from '../../../../core';
import type {
  CloudflareDurableObjectSQLiteClient,
  CloudflareDurableObjectSQLiteDriverType,
} from '../connections';
import { CloudflareDurableObjectSQLiteDriverType as driverType } from '../connections';
import { sqliteSQLExecutor, type SQLiteExplain } from '../../core';

export type CloudflareDurableObjectSQLiteSQLExecutor = DbSQLExecutor<
  CloudflareDurableObjectSQLiteDriverType,
  CloudflareDurableObjectSQLiteClient,
  SQLExecutorTypes<never, SQLiteExplain>
>;

export const cloudflareDurableObjectSQLiteSQLExecutor = (
  serializer: JSONSerializer,
): CloudflareDurableObjectSQLiteSQLExecutor =>
  sqliteSQLExecutor<typeof driverType, never>(driverType, serializer);
