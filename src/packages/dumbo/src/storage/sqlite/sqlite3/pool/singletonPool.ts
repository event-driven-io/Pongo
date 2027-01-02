import {
  createConnectionPool,
  createSingletonConnectionPool,
  sqlExecutorInConnection,
  transactionFactoryWithConnection,
  wrapPooledConnection,
  type AbortContext,
  type ConnectionPool,
  type WithConnectionFactory,
} from '../../../../core';
import { guardExclusiveAccess } from '../../../../core/taskProcessing';
import type { AnySQLiteConnection } from '../../core';

export const DEFAULT_SQLITE_MAX_TASK_IDLE_TIME_MS = 30_000;

export type SQLiteActiveConnection<SQLiteConnectionType> = {
  connection: SQLiteConnectionType;
};

export type SQLiteConnectionContext<SQLiteConnectionType> = {
  current: () => SQLiteActiveConnection<SQLiteConnectionType> | undefined;
  run: <Result>(
    active: SQLiteActiveConnection<SQLiteConnectionType>,
    handle: () => Promise<Result>,
  ) => Promise<Result>;
};

export const createSQLiteConnectionContext = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(): SQLiteConnectionContext<SQLiteConnectionType> | undefined => {
  if (typeof process === 'undefined') return undefined;

  const asyncHooks = process.getBuiltinModule?.('node:async_hooks');
  if (!asyncHooks) return undefined;

  const context = new asyncHooks.AsyncLocalStorage<
    SQLiteActiveConnection<SQLiteConnectionType>
  >();

  return {
    current: () => context.getStore(),
    run: (active, handle) => context.run(active, handle),
  };
};

export type SQLite3SingletonPoolOptions<
  SQLiteConnectionType extends AnySQLiteConnection,
> = {
  driverType: SQLiteConnectionType['driverType'];
  getConnection: (
    context: AbortContext,
  ) => SQLiteConnectionType | Promise<SQLiteConnectionType>;
  closeConnection?: (connection: SQLiteConnectionType) => void | Promise<void>;
  maxQueueSize?: number;
  maxTaskIdleTime?: number;
  connectionContext?: SQLiteConnectionContext<SQLiteConnectionType>;
};

export const sqlite3SingletonPool = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: SQLite3SingletonPoolOptions<SQLiteConnectionType>,
): ConnectionPool<SQLiteConnectionType> => {
  const inner = createSingletonConnectionPool<SQLiteConnectionType>({
    driverType: options.driverType,
    getConnection: options.getConnection,
    ...(options.closeConnection
      ? { closeConnection: options.closeConnection }
      : {}),
  });
  const writerGuard = guardExclusiveAccess({
    maxQueueSize: options.maxQueueSize ?? 1000,
    maxTaskIdleTime:
      options.maxTaskIdleTime ?? DEFAULT_SQLITE_MAX_TASK_IDLE_TIME_MS,
  });
  const connectionContext =
    options.connectionContext ?? createSQLiteConnectionContext();

  const withConnection: WithConnectionFactory<SQLiteConnectionType>['withConnection'] =
    (handle, connectionOptions) =>
      connectionOptions?.readonly || connectionContext?.current()
        ? inner.withConnection(handle, connectionOptions)
        : writerGuard.execute(
            (context) =>
              inner.withConnection(
                (connection) =>
                  connectionContext
                    ? connectionContext.run({ connection }, () =>
                        handle(connection, context),
                      )
                    : handle(connection, context),
                connectionOptions,
              ),
            connectionOptions,
          );

  return createConnectionPool<SQLiteConnectionType>({
    driverType: options.driverType,
    maxConnections: 1,
    connection: async (connectionOptions) =>
      queuedConnection(
        await inner.connection(connectionOptions),
        inner.withConnection,
        withConnection,
      ),
    withConnection,
    close: async (closeOptions) => {
      await writerGuard.stop(closeOptions);
      await inner.close(closeOptions);
    },
  });
};

const queuedConnection = <SQLiteConnectionType extends AnySQLiteConnection>(
  connection: SQLiteConnectionType,
  withSharedConnection: WithConnectionFactory<SQLiteConnectionType>['withConnection'],
  withWriterConnection: WithConnectionFactory<SQLiteConnectionType>['withConnection'],
): SQLiteConnectionType => {
  let transactionBegin: Promise<void> | null = null;

  const withConnection: typeof withWriterConnection = async (
    handle,
    options,
  ) => {
    await transactionBegin;
    return transactionBegin
      ? withSharedConnection(handle, options)
      : withWriterConnection(handle, options);
  };

  const withTransactionConnection: typeof withWriterConnection = async (
    handle,
    options,
  ) => {
    if (transactionBegin) return withConnection(handle, options);

    const begun = Promise.withResolvers<void>();
    transactionBegin = begun.promise;
    try {
      return await withWriterConnection((writer, context) => {
        begun.resolve();
        return handle(writer, context);
      }, options);
    } finally {
      transactionBegin = null;
      begun.resolve();
    }
  };

  return wrapPooledConnection(
    {
      ...connection,
      execute: sqlExecutorInConnection(withConnection),
      transaction: transactionFactoryWithConnection(
        connection.driverType,
        withTransactionConnection,
      ).transaction,
      withTransaction: transactionFactoryWithConnection(
        connection.driverType,
        withConnection,
      ).withTransaction,
    },
    connection.close,
  );
};
