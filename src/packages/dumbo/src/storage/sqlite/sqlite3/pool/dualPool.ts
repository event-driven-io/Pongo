import { cpus } from 'os';
import {
  boundedConnections,
  connectionPoolFrom,
  type AbortContext,
  type ConnectionProvider,
} from '../../../../core';
import { guardInitializedOnce } from '../../../../core/taskProcessing';
import type {
  AnySQLiteConnection,
  SQLiteConnectionFactory,
  SQLiteConnectionOptions,
  SQLitePool,
} from '../../core';
import { mapSqliteError } from '../../core/errors';
import {
  createSQLiteConnectionContext,
  sqlite3WriterConnection,
} from './singletonPool';

export type SQLiteDualPoolOptions<
  SQLiteConnectionType extends AnySQLiteConnection,
  ConnectionOptions extends SQLiteConnectionOptions,
> = {
  driverType: SQLiteConnectionType['driverType'];
  dual?: true;
  singleton?: false;
  pooled?: true;
  connection?: never;
  readerPoolSize?: number;
  maxTaskIdleTime?: number;
  sqliteConnectionFactory: SQLiteConnectionFactory<
    SQLiteConnectionType,
    ConnectionOptions
  >;
  connectionOptions?: ConnectionOptions;
};

export const sqliteDualConnectionPool = <
  SQLiteConnectionType extends AnySQLiteConnection,
  ConnectionOptions extends SQLiteConnectionOptions,
>(
  options: SQLiteDualPoolOptions<SQLiteConnectionType, ConnectionOptions>,
): SQLitePool<SQLiteConnectionType> => {
  const { sqliteConnectionFactory, connectionOptions } = options;
  const readerPoolSize = options.readerPoolSize ?? Math.max(4, cpus().length);
  const connectionContext =
    createSQLiteConnectionContext<SQLiteConnectionType>();

  let databaseInitPromise: Promise<void> | null = null;

  const guardSingleConnection = guardInitializedOnce(async (context) => {
    if (databaseInitPromise !== null) {
      return databaseInitPromise;
    }

    const initConnection = sqliteConnectionFactory({
      ...connectionOptions,
      skipDatabasePragmas: false,
      readonly: false,
    } as ConnectionOptions);

    const initPromise = initConnection.open(context);
    databaseInitPromise = initPromise;

    try {
      await initPromise;
      await initConnection.close();
    } catch (error) {
      databaseInitPromise = null;
      await initConnection.close();
      throw mapSqliteError(error);
    }
  });

  const ensureDatabaseInitialized = async (
    context: AbortContext,
  ): Promise<void> => {
    if (databaseInitPromise !== null) {
      return databaseInitPromise;
    }

    return guardSingleConnection.ensureInitialized({ abort: context.abort });
  };

  const wrappedConnectionFactory = async (
    readonly: boolean,
    connectionOptions: ConnectionOptions | undefined,
    context: AbortContext,
  ): Promise<SQLiteConnectionType> => {
    await ensureDatabaseInitialized(context);

    const connection = sqliteConnectionFactory({
      ...connectionOptions,
      skipDatabasePragmas: true,
      readonly,
    } as ConnectionOptions);

    await connection.open(context);

    return connection;
  };

  const writer = sqlite3WriterConnection<SQLiteConnectionType>({
    driverType: options.driverType,
    getConnection: (context) =>
      wrappedConnectionFactory(false, connectionOptions, context),
    ...(connectionContext ? { connectionContext } : {}),
    ...(options.maxTaskIdleTime !== undefined
      ? { maxTaskIdleTime: options.maxTaskIdleTime }
      : {}),
  });

  const readers = boundedConnections<SQLiteConnectionType>({
    getConnection: (context) =>
      wrappedConnectionFactory(true, connectionOptions, context),
    maxConnections: readerPoolSize,
  });
  const readerOrActiveWriter = () =>
    connectionContext?.current() ? writer.writes : readers;

  const reads: ConnectionProvider<SQLiteConnectionType> = {
    ...readers,
    acquire: (acquireOptions) => readerOrActiveWriter().acquire(acquireOptions),
    execute: (operation, executeOptions) =>
      readerOrActiveWriter().execute(operation, executeOptions),
  };

  return {
    ...connectionPoolFrom({
      driverType: options.driverType,
      reads,
      writes: writer.writes,
    }),
    connection: (connectionOptions) =>
      connectionOptions?.readonly
        ? reads.acquire(connectionOptions)
        : writer.connection(connectionOptions),
    close: async (closeOptions) => {
      await guardSingleConnection.stop(closeOptions);
      await Promise.all([
        writer.writes.stop(closeOptions),
        readers.stop(closeOptions),
      ]);
    },
  };
};
