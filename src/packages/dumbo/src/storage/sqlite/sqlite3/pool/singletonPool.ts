import {
  connectionPoolFrom,
  sharedConnection,
  type AbortContext,
  type ConnectionPool,
  type ConnectionSource,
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

export const sqlite3SharedConnection = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: Omit<
    SQLite3SingletonPoolOptions<SQLiteConnectionType>,
    'driverType'
  >,
): Record<'reads' | 'writes', ConnectionSource<SQLiteConnectionType>> => {
  const shared = sharedConnection<SQLiteConnectionType>(options);
  const writerGuard = guardExclusiveAccess({
    maxQueueSize: options.maxQueueSize ?? 1000,
    maxTaskIdleTime:
      options.maxTaskIdleTime ?? DEFAULT_SQLITE_MAX_TASK_IDLE_TIME_MS,
  });
  const connectionContext =
    options.connectionContext ?? createSQLiteConnectionContext();

  const reads: ConnectionSource<SQLiteConnectionType> = {
    ...shared,
    use: (operation, useOptions) => {
      const active = connectionContext?.current()?.connection;
      return shared.use(
        (connection, context) => operation(active ?? connection, context),
        useOptions,
      );
    },
  };

  const writes: ConnectionSource<SQLiteConnectionType> = {
    ...shared,
    use: (operation, useOptions) =>
      connectionContext?.current()
        ? reads.use(operation, useOptions)
        : writerGuard.execute(
            (context) =>
              shared.use((connection) => {
                const run = () => operation(connection, context);
                return connectionContext
                  ? connectionContext.run({ connection }, run)
                  : run();
              }, useOptions),
            useOptions,
          ),
    stop: async (stopOptions) => {
      await writerGuard.stop(stopOptions);
      await shared.stop(stopOptions);
    },
  };

  return { reads, writes };
};

export const sqlite3SingletonPool = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: SQLite3SingletonPoolOptions<SQLiteConnectionType>,
): ConnectionPool<SQLiteConnectionType> =>
  connectionPoolFrom({
    driverType: options.driverType,
    ...sqlite3SharedConnection(options),
  });
