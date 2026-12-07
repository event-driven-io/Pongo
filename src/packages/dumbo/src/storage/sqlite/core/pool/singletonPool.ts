import {
  createSingletonConnectionPool,
  type ConnectionPool,
  type WithDatabaseTransactionFactory,
  type AbortContext,
  type AbortOptions,
  type PoolCloseOptions,
  executeInAmbientConnection,
} from '../../../../core';
import { guardExclusiveAccess } from '../../../../core/taskProcessing';
import type { AnySQLiteConnection } from '../connections';

export const DEFAULT_SQLITE_MAX_TASK_IDLE_TIME_MS = 30_000;

export type SQLiteActiveConnection<
  SQLiteConnectionType extends AnySQLiteConnection,
> = {
  connection: SQLiteConnectionType;
};

export type SQLiteConnectionContext<
  SQLiteConnectionType extends AnySQLiteConnection,
> = {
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

export type SQLiteSingletonPoolOptions<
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

export const sqliteSingletonPool = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: SQLiteSingletonPoolOptions<SQLiteConnectionType>,
): ConnectionPool<SQLiteConnectionType> => {
  const inner = createSingletonConnectionPool<SQLiteConnectionType>({
    driverType: options.driverType,
    getConnection: options.getConnection,
    ...(options.closeConnection
      ? { closeConnection: options.closeConnection }
      : {}),
  });
  const connectionGuard = guardExclusiveAccess({
    maxQueueSize: options.maxQueueSize ?? 1000,
    maxTaskIdleTime:
      options.maxTaskIdleTime ?? DEFAULT_SQLITE_MAX_TASK_IDLE_TIME_MS,
  });
  const connectionContext =
    options.connectionContext ?? createSQLiteConnectionContext();

  const activeConnection = (): SQLiteConnectionType | undefined =>
    connectionContext?.current()?.connection;

  const runInConnectionContext = <Result>(
    connection: SQLiteConnectionType,
    operation: () => Promise<Result>,
  ): Promise<Result> =>
    connectionContext
      ? connectionContext.run({ connection }, operation)
      : operation();

  const runOnConnection = <Result>(
    handle: (
      connection: SQLiteConnectionType,
      context: AbortContext,
    ) => Promise<Result>,
    options?: AbortOptions,
  ): Promise<Result> => {
    const connection = activeConnection();
    if (connection) {
      return inner.withConnection(
        (_connection, context) => handle(connection, context),
        { abort: options?.abort },
      );
    }

    return connectionGuard.execute(
      (context) =>
        inner.withConnection((connection) => handle(connection, context), {
          abort: options?.abort,
        }),
      options,
    );
  };

  return {
    driverType: inner.driverType,
    connection: inner.connection.bind(inner),
    transaction: inner.transaction.bind(inner),
    withConnection: (handle, connectionOptions) =>
      runOnConnection(
        (connection, context) =>
          runInConnectionContext(connection, () =>
            executeInAmbientConnection((current) => handle(current, context), {
              ...connectionOptions,
              connection: () => Promise.resolve(connection),
            }),
          ),
        connectionOptions,
      ),
    withTransaction: (handle, transactionOptions) =>
      runOnConnection(
        (connection, context) =>
          runInConnectionContext(connection, () => {
            const withTransaction =
              connection.withTransaction as WithDatabaseTransactionFactory<SQLiteConnectionType>['withTransaction'];
            return withTransaction(
              (transaction) => handle(transaction, context),
              transactionOptions,
            );
          }),
        transactionOptions,
      ),
    execute: {
      query: (sql, queryOptions) =>
        runOnConnection(
          (connection) => connection.execute.query(sql, queryOptions),
          queryOptions,
        ),
      batchQuery: (sqls, queryOptions) =>
        runOnConnection(
          (connection) => connection.execute.batchQuery(sqls, queryOptions),
          queryOptions,
        ),
      command: (sql, commandOptions) =>
        runOnConnection(
          (connection) => connection.execute.command(sql, commandOptions),
          commandOptions,
        ),
      batchCommand: (sqls, commandOptions) =>
        runOnConnection(
          (connection) => connection.execute.batchCommand(sqls, commandOptions),
          commandOptions,
        ),
    },
    close: async (closeOptions?: PoolCloseOptions) => {
      await connectionGuard.stop(closeOptions);
      await inner.close(closeOptions);
    },
  };
};
