export * from './connections';
import {
  canHandleDriverWithConnectionString,
  dumboDatabaseDriverRegistry,
  JSONSerializer,
  type DumboConnectionOptions,
  type DumboDatabaseDriver,
} from '../../../core';
import {
  DefaultSQLiteMigratorOptions,
  InMemorySQLiteDatabase,
  isInMemoryDatabase,
  SQLiteConnectionString,
  sqliteFormatter,
  sqliteMetadata,
  sqlitePool,
  toSqlitePoolOptions,
  type SQLitePool,
  type SQLitePoolOptions,
} from '../core';
import {
  sqlite3Connection,
  SQLite3DriverType,
  type SQLite3Connection,
  type SQLite3ConnectionOptions,
} from './connections';
import { sqliteDualConnectionPool } from './pool/dualPool';
import { validateSQLiteTimeouts } from '../core/connections/timeouts';
import { sqlite3SingletonPool } from './pool/singletonPool';

type SQLite3DumboPoolOptions = Omit<
  SQLitePoolOptions<SQLite3Connection, SQLite3ConnectionOptions>,
  'driverType'
>;

type SQLite3ConnectionOptionFields = Omit<
  SQLite3ConnectionOptions,
  'fileName' | 'connectionString'
> & {
  fileName?: string | SQLiteConnectionString;
  connectionString?: string | SQLiteConnectionString;
};

export type SQLite3DumboOptions = SQLite3DumboPoolOptions &
  SQLite3ConnectionOptionFields & { serializer?: JSONSerializer };

export type SQLite3PoolOptions = SQLite3DumboOptions;

export type Sqlite3Pool = SQLitePool<SQLite3Connection>;

const toSQLite3ConnectionOptions = (
  options: SQLite3DumboOptions,
): SQLite3ConnectionOptions => {
  const { fileName, connectionString, client, ...connectionOptions } = options;

  if (client) {
    return {
      ...connectionOptions,
      client,
    };
  }

  if (fileName !== undefined) {
    return {
      ...connectionOptions,
      fileName,
    };
  }

  return {
    ...connectionOptions,
    connectionString: connectionString ?? InMemorySQLiteDatabase,
  };
};

export const sqlite3Pool = (
  options: SQLite3DumboOptions,
): SQLitePool<SQLite3Connection> => {
  // Ambient: caller-managed connection. No acquisition, no serialisation.
  if ('connection' in options && options.connection) {
    return sqlitePool(
      toSqlitePoolOptions({
        ...options,
        driverType: SQLite3DriverType,
      }),
    );
  }

  validateSQLiteTimeouts(options.timeouts);
  const connectionOptions = toSQLite3ConnectionOptions(options);

  const sqliteConnectionFactory = (opts: SQLite3ConnectionOptions) =>
    sqlite3Connection({
      ...opts,
      serializer: options.serializer ?? JSONSerializer,
    });

  // Singleton-shaped: in-memory DBs, an explicit client, or `singleton: true`.
  // One connection shared across callers — wrap it so concurrent callers
  // serialise through a single-slot TaskProcessor with ALS-based reentrancy.
  const isSingleton =
    isInMemoryDatabase(options) ||
    ('client' in options && Boolean(options.client)) ||
    options.singleton === true;

  const lifecycleOptions = extractLifecycleOptions(options);

  if (isSingleton) {
    return sqlite3SingletonPool<SQLite3Connection>({
      driverType: SQLite3DriverType,
      getConnection: () => sqliteConnectionFactory(connectionOptions),
      ...('client' in options && options.client
        ? { closeConnection: () => Promise.resolve() }
        : {}),
      ...lifecycleOptions,
    });
  }

  // Default: file-backed dual pool. Its writer side is serialised inside
  // sqliteDualConnectionPool via the same primitive.
  const readerPoolSize = (options as { readerPoolSize?: number })
    .readerPoolSize;
  return sqliteDualConnectionPool({
    driverType: SQLite3DriverType,
    sqliteConnectionFactory,
    connectionOptions,
    ...(readerPoolSize !== undefined ? { readerPoolSize } : {}),
    ...lifecycleOptions,
  });
};

const extractLifecycleOptions = (
  options: SQLite3DumboOptions,
): { maxTaskIdleTime?: number } => {
  const lifecycle = options as {
    maxTaskIdleTime?: number;
  };
  return {
    ...(lifecycle.maxTaskIdleTime !== undefined
      ? { maxTaskIdleTime: lifecycle.maxTaskIdleTime }
      : {}),
  };
};

const tryParseConnectionString = (connectionString: string) => {
  try {
    return SQLiteConnectionString(connectionString);
  } catch {
    return null;
  }
};

export const sqlite3DumboDriver = {
  driverType: SQLite3DriverType,
  createPool: (options) => sqlite3Pool(options),
  sqlFormatter: sqliteFormatter,
  defaultMigratorOptions: DefaultSQLiteMigratorOptions,
  canHandle: canHandleDriverWithConnectionString(
    SQLite3DriverType,
    tryParseConnectionString,
  ),
  databaseMetadata: sqliteMetadata,
} satisfies DumboDatabaseDriver<
  SQLite3Connection,
  SQLite3DumboOptions,
  Sqlite3Pool
>;

export const useSqlite3DumboDriver = () => {
  dumboDatabaseDriverRegistry.register(SQLite3DriverType, sqlite3DumboDriver);
};

export type SQLite3DumboConnectionOptions = DumboConnectionOptions<
  typeof sqlite3DumboDriver
> & { connectionString: string | SQLiteConnectionString };

useSqlite3DumboDriver();

export * from './connections';
export * from './formatter';
export * from './transactions';
