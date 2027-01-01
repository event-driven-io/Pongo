import { validateSQLiteTimeouts, type SQLiteTimeouts } from './timeouts';
import type { SQLTimeouts } from '../../../../core';
import type { SQLiteDriverType } from '..';
import type { JSONSerializer } from '../../../../core';
import {
  createAmbientConnection,
  createConnection,
  type AnyDatabaseTransaction,
  type BatchSQLCommandOptions,
  type Connection,
  type ConnectionOptions,
  type ConnectionTypes,
  type DatabaseConnectionOptions,
  type InferDbClientFromConnection,
  type InferDriverTypeFromConnection,
  transactionFactoryWithDbClient,
  SQL,
  type ConnectionTransactionFactory,
  type SQLCommandOptions,
  type SQLExecutor,
  type SQLExecutorCapabilities,
  type InferTimeoutsFromConnection,
} from '../../../../core';
import { mapSqliteError } from '../errors';
import {
  sqliteSQLExecutor,
  type SQLiteErrorMapper,
  type SQLiteExplain,
} from '../execute';
import {
  sqliteTransaction,
  type SQLiteTransactionMode,
  type SQLiteTransactionOptions,
} from '../transactions';
import type {
  SQLiteConnectionString,
  SQLitePragmaOptions,
} from './connectionString';

export type SQLiteCommandOptions<Timeouts extends SQLTimeouts = never> =
  SQLCommandOptions<Timeouts> & {
    ignoreChangesCount?: boolean;
  };

export type BatchSQLiteCommandOptions<Timeouts extends SQLTimeouts = never> =
  SQLiteCommandOptions<Timeouts> & BatchSQLCommandOptions<Timeouts>;

export type SQLiteParameters =
  object | string | bigint | number | boolean | null;

export type SQLiteClient<Timeouts extends SQLTimeouts = SQLTimeouts> = {
  connect: () => Promise<void>;
  close: () => Promise<void>;
} & Omit<
  SQLExecutor<SQLExecutorCapabilities<Timeouts, SQLiteExplain>>,
  'explain'
>;

export type SQLitePoolClient<Timeouts extends SQLTimeouts = SQLTimeouts> = {
  release: () => void;
} & Omit<
  SQLExecutor<SQLExecutorCapabilities<Timeouts, SQLiteExplain>>,
  'explain'
>;

export type SQLiteClientFactory<
  SQLiteClientType extends SQLiteClient = SQLiteClient,
  ClientOptions = SQLiteClientOptions,
> = (options: ClientOptions) => SQLiteClientType;

export type SQLiteClientOrPoolClient<
  Timeouts extends SQLTimeouts = SQLTimeouts,
> = SQLitePoolClient<Timeouts> | SQLiteClient<Timeouts>;

export interface SQLiteError extends Error {
  errno: number;
}

export const isSQLiteError = (error: unknown): error is SQLiteError => {
  if (error instanceof Error && 'code' in error) {
    return true;
  }

  return false;
};

export type SQLiteConnectionTypes<
  DriverType extends SQLiteDriverType = SQLiteDriverType,
  SQLiteClientType extends SQLiteClientOrPoolClient = SQLiteClientOrPoolClient,
  TransactionType extends AnyDatabaseTransaction = AnyDatabaseTransaction,
  ConnectionOptionsType extends DatabaseConnectionOptions<DriverType> =
    DatabaseConnectionOptions<DriverType>,
> = ConnectionTypes<
  DriverType,
  SQLiteClientType,
  TransactionType,
  ConnectionOptionsType,
  SQLiteExplain
>;

export type AnySQLiteConnection = Connection<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  any,
  SQLiteConnectionTypes<
    SQLiteDriverType,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any,
    AnyDatabaseTransaction<SQLiteExplain>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >
>;

export type SQLiteConnectionOptions<
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
> = ConnectionOptions<ConnectionType> & SQLiteClientOptions;

export type SQLiteClientConnectionDefinitionOptions<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ConnectionOptions = SQLiteConnectionOptions,
> = {
  driverType: InferDriverTypeFromConnection<SQLiteConnectionType>;
  type: 'Client';
  sqliteClientFactory: SQLiteClientFactory<
    InferDbClientFromConnection<SQLiteConnectionType>,
    ConnectionOptions
  >;
  connectionOptions: Omit<
    SQLiteConnectionOptions<SQLiteConnectionType>,
    'timeouts'
  > & { timeouts?: SQLiteTimeouts | undefined };
  serializer: JSONSerializer;
};

export type SQLitePoolConnectionDefinitionOptions<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ConnectionOptions = SQLiteConnectionOptions,
> = {
  driverType: InferDriverTypeFromConnection<SQLiteConnectionType>;
  type: 'PoolClient';
  sqliteClientFactory: SQLiteClientFactory<
    InferDbClientFromConnection<SQLiteConnectionType>,
    ConnectionOptions
  >;
  connectionOptions: Omit<
    SQLiteConnectionOptions<SQLiteConnectionType>,
    'timeouts'
  > & { timeouts?: SQLiteTimeouts | undefined };
  serializer: JSONSerializer;
};

export type SQLiteConnectionDefinitionOptions<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ClientOptions = SQLiteClientOptions,
> =
  | SQLiteClientConnectionDefinitionOptions<SQLiteConnectionType, ClientOptions>
  | SQLitePoolConnectionDefinitionOptions<SQLiteConnectionType, ClientOptions>;

export type SQLiteConnectionFactory<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ConnectionOptions extends SQLiteConnectionOptions = SQLiteConnectionOptions,
> = (options: ConnectionOptions) => SQLiteConnectionType;

export type SqliteAmbientClientConnectionOptions<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
> = {
  driverType: SQLiteConnectionType['driverType'];
  client: InferDbClientFromConnection<SQLiteConnectionType>;
  allowNestedTransactions?: boolean;
  defaultTransactionMode?: SQLiteTransactionMode;
  serializer: JSONSerializer;
  errorMapper?: SQLiteErrorMapper;
  transactionFactory?: ConnectionTransactionFactory<SQLiteConnectionType>;
};

export const sqliteAmbientClientConnection = <
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
>(
  options: SqliteAmbientClientConnectionOptions<SQLiteConnectionType>,
) => {
  const {
    client,
    driverType,
    transactionFactory,
    allowNestedTransactions,
    defaultTransactionMode,
    serializer,
    errorMapper,
  } = options;

  const defaultOptions: SQLiteTransactionOptions = {
    ...(defaultTransactionMode === undefined
      ? {}
      : { mode: defaultTransactionMode }),
    allowNestedTransactions: allowNestedTransactions ?? false,
  };

  return createAmbientConnection<SQLiteConnectionType>({
    driverType,
    client,
    transactionFactory:
      transactionFactory ??
      ((connect, connection) =>
        transactionFactoryWithDbClient({
          connect,
          defaultOptions,
          initTransaction: sqliteTransaction(
            driverType,
            connection,
            serializer,
          ),
        })),
    executor: ({ serializer }) =>
      sqliteSQLExecutor<
        SQLiteConnectionType['driverType'],
        InferTimeoutsFromConnection<SQLiteConnectionType>
      >(driverType, serializer, undefined, errorMapper),
    serializer,
    connectionOptions: { transactionOptions: defaultOptions },
  });
};

export const sqliteClientConnection = <
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ClientOptions = SQLiteClientOptions,
>(
  options: SQLiteClientConnectionDefinitionOptions<
    SQLiteConnectionType,
    ClientOptions
  >,
): SQLiteConnectionType => sqliteConnection(options);

export const sqlitePoolClientConnection = <
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ClientOptions = SQLiteClientOptions,
>(
  options: SQLitePoolConnectionDefinitionOptions<
    SQLiteConnectionType,
    ClientOptions
  >,
): SQLiteConnectionType => sqliteConnection(options);

export function sqliteConnection<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ClientOptions = SQLiteClientOptions,
>(
  options: SQLiteConnectionDefinitionOptions<
    SQLiteConnectionType,
    ClientOptions
  >,
): SQLiteConnectionType {
  const { connectionOptions, sqliteClientFactory, serializer } = options;

  const defaultOptions: SQLiteTransactionOptions = {
    ...(connectionOptions.defaultTransactionMode === undefined
      ? {}
      : { mode: connectionOptions.defaultTransactionMode }),
    ...connectionOptions.transactionOptions,
  };

  let client: InferDbClientFromConnection<SQLiteConnectionType> | null = null;

  const connect = async (): Promise<
    InferDbClientFromConnection<SQLiteConnectionType>
  > => {
    if (client) return Promise.resolve(client);

    const created = sqliteClientFactory(connectionOptions as ClientOptions);
    client = created;
    const lifecycle = created as SQLiteClient | SQLitePoolClient;

    if ('connect' in lifecycle) {
      try {
        await lifecycle.connect();
      } catch (error) {
        throw mapSqliteError(error);
      }
    }

    if (
      'client' in connectionOptions &&
      connectionOptions.timeouts !== undefined
    ) {
      validateSQLiteTimeouts(connectionOptions.timeouts);
      if (connectionOptions.timeouts.busyMS !== undefined)
        await lifecycle.command(
          SQL`PRAGMA busy_timeout = ${SQL.plain(String(connectionOptions.timeouts.busyMS))}`,
        );
    }
    return created;
  };

  return createConnection<SQLiteConnectionType>({
    driverType: options.driverType,
    connect,
    close: async () => {
      if (client === null) return;
      const lifecycle = client as SQLiteClient | SQLitePoolClient;
      if (options.type === 'PoolClient') {
        (lifecycle as SQLitePoolClient).release();
      } else if ('close' in lifecycle) await lifecycle.close();
      else lifecycle.release();
    },
    transactionFactory: (connect, connection) =>
      transactionFactoryWithDbClient({
        connect,
        defaultOptions,
        initTransaction: sqliteTransaction(
          options.driverType,
          connection,
          serializer,
        ),
      }),
    executor: ({ serializer }) =>
      sqliteSQLExecutor<
        SQLiteConnectionType['driverType'],
        InferTimeoutsFromConnection<SQLiteConnectionType>
      >(options.driverType, serializer, undefined, undefined),
    serializer,
    connectionOptions: { transactionOptions: defaultOptions },
  });
}

export type InMemorySQLiteDatabase = ':memory:';
export const InMemorySQLiteDatabase = ':memory:' as SQLiteConnectionString;

export type { SQLitePragmaOptions } from './connectionString';

export const DEFAULT_SQLITE_PRAGMA_OPTIONS: SQLitePragmaOptions = {
  journal_mode: 'WAL',
  synchronous: 'NORMAL',
  cache_size: -1000000,
  foreign_keys: true,
  temp_store: 'MEMORY',
  busy_timeout: 5000,
  mmap_size: 268435456,
};

export type SQLiteClientOptions = {
  pragmaOptions?: Partial<SQLitePragmaOptions>;
  defaultTransactionMode?: SQLiteTransactionMode;
  skipDatabasePragmas?: boolean;
  readonly?: boolean;
};

export * from './connectionString';
