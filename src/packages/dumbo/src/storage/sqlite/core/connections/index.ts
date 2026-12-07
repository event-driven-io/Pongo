import {
  setSQLiteTimeouts,
  validateSQLiteTimeouts,
  type SQLiteTimeouts,
} from './timeouts';
import { Abort, tracer } from '../../../../core';
import type { SQLTimeouts } from '../../../../core';
import type { SQLiteDriverType } from '..';
import type { JSONSerializer } from '../../../../core';
import {
  createAmbientConnection,
  createConnection,
  type AnyConnection,
  type BatchSQLCommandOptions,
  type Connection,
  type ConnectionOptions,
  type DatabaseTransaction,
  type DatabaseConnectionOptions,
  type InferDbClientFromConnection,
  type InferDriverTypeFromConnection,
  transactionFactoryWithDbClient,
  SQL,
  type ConnectionTransactionFactory,
  type SQLCommandOptions,
  type SQLExecutor,
  type WithConnectionOptions,
  type AbortContext,
  type InferTimeoutsFromConnection,
} from '../../../../core';
import { mapSqliteError } from '../errors';
import { sqliteSQLExecutor, type SQLiteErrorMapper } from '../execute';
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
} & SQLExecutor<Timeouts>;

export type SQLitePoolClient<Timeouts extends SQLTimeouts = SQLTimeouts> = {
  release: () => void;
} & SQLExecutor<Timeouts>;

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

export type SQLiteClientConnection<
  Self extends AnyConnection = AnyConnection,
  DriverType extends SQLiteDriverType = SQLiteDriverType,
  SQLiteClientType extends SQLiteClient = SQLiteClient,
  TransactionType extends DatabaseTransaction<Self> = DatabaseTransaction<Self>,
  ConnectionOptionsType extends DatabaseConnectionOptions =
    DatabaseConnectionOptions,
> = Connection<
  Self,
  DriverType,
  SQLiteClientType,
  TransactionType,
  ConnectionOptionsType
>;

export type SQLitePoolClientConnection<
  Self extends AnyConnection = AnyConnection,
  DriverType extends SQLiteDriverType = SQLiteDriverType,
  SQLitePoolClientType extends SQLitePoolClient = SQLitePoolClient,
  TransactionType extends DatabaseTransaction<Self> = DatabaseTransaction<Self>,
  ConnectionOptionsType extends DatabaseConnectionOptions =
    DatabaseConnectionOptions,
> = Connection<
  Self,
  DriverType,
  SQLitePoolClientType,
  TransactionType,
  ConnectionOptionsType
>;

export type SQLiteConnection<
  Self extends AnyConnection = AnyConnection,
  DriverType extends SQLiteDriverType = SQLiteDriverType,
  SQLiteClientType extends SQLiteClientOrPoolClient =
    SQLiteClient | SQLitePoolClient,
  TransactionType extends DatabaseTransaction<Self> = DatabaseTransaction<Self>,
  ConnectionOptionsType extends DatabaseConnectionOptions =
    DatabaseConnectionOptions,
> =
  | (SQLiteClientType extends SQLiteClient
      ? SQLiteClientConnection<
          Self,
          DriverType,
          SQLiteClientType,
          TransactionType,
          ConnectionOptionsType
        >
      : never)
  | (SQLiteClientType extends SQLitePoolClient
      ? SQLitePoolClientConnection<
          Self,
          DriverType,
          SQLiteClientType,
          TransactionType,
          ConnectionOptionsType
        >
      : never);

export type AnySQLiteClientConnection =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  SQLiteClientConnection<any, any, any, any, any>;

export type AnySQLitePoolClientConnection =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  SQLitePoolClientConnection<any, any, any, any, any>;

export type AnySQLiteConnection =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  SQLiteConnection<any, any, any, any, any>;

export type SQLiteConnectionOptions<
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
> = ConnectionOptions<ConnectionType> & SQLiteClientOptions;

export type SQLiteClientConnectionDefinitionOptions<
  SQLiteConnectionType extends AnySQLiteClientConnection =
    AnySQLiteClientConnection,
  ConnectionOptions = SQLiteConnectionOptions,
> = {
  driverType: InferDriverTypeFromConnection<SQLiteConnectionType>;
  type: 'Client';
  sqliteClientFactory: SQLiteClientFactory<
    InferDbClientFromConnection<SQLiteConnectionType>,
    ConnectionOptions
  >;
  connectionOptions: SQLiteConnectionOptions<SQLiteConnectionType>;
  serializer: JSONSerializer;
};

export type SQLitePoolConnectionDefinitionOptions<
  SQLiteConnectionType extends AnySQLitePoolClientConnection =
    AnySQLitePoolClientConnection,
  ConnectionOptions = SQLiteConnectionOptions,
> = {
  driverType: InferDriverTypeFromConnection<SQLiteConnectionType>;
  type: 'PoolClient';
  sqliteClientFactory: SQLiteClientFactory<
    InferDbClientFromConnection<SQLiteConnectionType>,
    ConnectionOptions
  >;
  connectionOptions: SQLiteConnectionOptions<SQLiteConnectionType>;
  serializer: JSONSerializer;
};

export type SQLiteConnectionDefinitionOptions<
  SQLiteConnectionType extends AnySQLitePoolClientConnection =
    AnySQLitePoolClientConnection,
  ClientOptions = SQLiteClientOptions,
> =
  | SQLiteClientConnectionDefinitionOptions<SQLiteConnectionType, ClientOptions>
  | SQLitePoolConnectionDefinitionOptions<SQLiteConnectionType, ClientOptions>;

export type SQLiteConnectionFactory<
  SQLiteConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  ConnectionOptions extends SQLiteConnectionOptions = SQLiteConnectionOptions,
> = (options: ConnectionOptions) => SQLiteConnectionType;

export type SqliteAmbientClientConnectionOptions<
  SQLiteConnectionType extends AnySQLiteClientConnection =
    AnySQLiteClientConnection,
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
  SQLiteConnectionType extends AnySQLiteClientConnection =
    AnySQLiteClientConnection,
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

  const defaultOptions: SQLiteTransactionOptions<SQLiteTimeouts> = {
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
  });
};

export const sqliteClientConnection = <
  SQLiteConnectionType extends AnySQLiteClientConnection =
    AnySQLiteClientConnection,
  ClientOptions = SQLiteClientOptions,
>(
  options: SQLiteClientConnectionDefinitionOptions<
    SQLiteConnectionType,
    ClientOptions
  >,
): SQLiteConnectionType => sqliteConnection(options);

export const sqlitePoolClientConnection = <
  SQLiteConnectionType extends AnySQLiteClientConnection =
    AnySQLiteClientConnection,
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

  const defaultOptions: SQLiteTransactionOptions<SQLiteTimeouts> = {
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

  const connection = createConnection<SQLiteConnectionType>({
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
  });
  const scoped: SQLiteConnectionType = {
    ...connection,
    withConnection: async <Result>(
      handle: (
        connection: SQLiteConnectionType,
        context: AbortContext,
      ) => Promise<Result>,
      scopeOptions?: WithConnectionOptions<SQLiteTimeouts>,
    ): Promise<Result> => {
      Abort.throwIfAborted(scopeOptions);
      if (!scopeOptions?.timeouts)
        return handle(scoped, { abort: Abort.from(scopeOptions) });
      const client = (await connection.open({
        abort: Abort.from(scopeOptions),
      })) as SQLiteClientOrPoolClient;
      const restore = await setSQLiteTimeouts(client, scopeOptions.timeouts);
      let result: Result;
      try {
        result = await handle(scoped, { abort: Abort.from(scopeOptions) });
      } catch (error) {
        try {
          await restore();
        } catch (restoreError) {
          tracer.warn('db:sql:timeouts:restore:error', { error: restoreError });
        }
        throw error;
      }
      await restore();
      return result;
    },
  };
  return scoped;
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
