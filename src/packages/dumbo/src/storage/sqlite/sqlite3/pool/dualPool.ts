import { cpus } from 'os';
import {
  createBoundedConnectionPool,
  type AbortContext,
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
  sqlite3SingletonPool,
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

  const writerPool = sqlite3SingletonPool<SQLiteConnectionType>({
    driverType: options.driverType,
    getConnection: (context) =>
      wrappedConnectionFactory(false, connectionOptions, context),
    ...(connectionContext ? { connectionContext } : {}),
    ...(options.maxTaskIdleTime !== undefined
      ? { maxTaskIdleTime: options.maxTaskIdleTime }
      : {}),
  });

  const readerPool = createBoundedConnectionPool({
    driverType: options.driverType,
    getConnection: (context) =>
      wrappedConnectionFactory(true, connectionOptions, context),
    maxConnections: readerPoolSize,
  });

  const hasActiveConnection = () => !!connectionContext?.current();

  return {
    driverType: options.driverType,
    connection: (connectionOptions) =>
      connectionOptions?.readonly && !hasActiveConnection()
        ? readerPool.connection(connectionOptions)
        : writerPool.connection(connectionOptions),
    execute: {
      explain: (...args) =>
        hasActiveConnection()
          ? writerPool.execute.explain(...args)
          : readerPool.execute.explain(...args),
      query: (...args) =>
        hasActiveConnection()
          ? writerPool.execute.query(...args)
          : readerPool.execute.query(...args),
      batchQuery: (...args) =>
        hasActiveConnection()
          ? writerPool.execute.batchQuery(...args)
          : readerPool.execute.batchQuery(...args),
      stream: (...args) =>
        hasActiveConnection()
          ? writerPool.execute.stream(...args)
          : readerPool.execute.stream(...args),
      command: (...args) => writerPool.execute.command(...args),
      batchCommand: (...args) => writerPool.execute.batchCommand(...args),
    },
    withConnection: (handle, connectionOptions) =>
      connectionOptions?.readonly && !hasActiveConnection()
        ? readerPool.withConnection(handle, connectionOptions)
        : writerPool.withConnection(handle, connectionOptions),
    transaction: writerPool.transaction,
    withTransaction: writerPool.withTransaction,
    close: async (closeOptions) => {
      await guardSingleConnection.stop(closeOptions);
      await Promise.all([
        writerPool.close(closeOptions),
        readerPool.close(closeOptions),
      ]);
    },
  };
};
