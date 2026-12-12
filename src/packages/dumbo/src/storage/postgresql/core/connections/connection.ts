import type {
  AnyDatabaseTransaction,
  Connection,
  ConnectionPool,
  ConnectionTypes,
  DatabaseConnectionOptions,
} from '../../../../core';
import type { PostgreSQLDriverType } from '..';
import type { PostgreSQLExplain } from '../execute';

export type AnyPostgreSQLConnection = Connection<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  any,
  ConnectionTypes<
    PostgreSQLDriverType,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any,
    AnyDatabaseTransaction<PostgreSQLExplain>,
    DatabaseConnectionOptions<PostgreSQLDriverType>,
    PostgreSQLExplain
  >
>;

export type PostgreSQLPool<
  ConnectionType extends AnyPostgreSQLConnection = AnyPostgreSQLConnection,
> = ConnectionPool<ConnectionType>;
