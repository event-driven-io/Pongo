import {
  connectionPoolFrom,
  acquiredConnection,
  sharedConnection,
  type AbortContext,
  type ConnectionPool,
  type ConnectionProvider,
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

export const sqlite3WriterConnection = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: SQLite3SingletonPoolOptions<SQLiteConnectionType>,
): Record<'reads' | 'writes', ConnectionProvider<SQLiteConnectionType>> &
  Pick<ConnectionPool<SQLiteConnectionType>, 'connection'> => {
  const shared = sharedConnection<SQLiteConnectionType>(options);
  const writerGuard = guardExclusiveAccess({
    maxQueueSize: options.maxQueueSize ?? 1000,
    maxTaskIdleTime:
      options.maxTaskIdleTime ?? DEFAULT_SQLITE_MAX_TASK_IDLE_TIME_MS,
  });
  const connectionContext =
    options.connectionContext ?? createSQLiteConnectionContext();

  const reads: ConnectionProvider<SQLiteConnectionType> = {
    ...shared,
    execute: (operation, executeOptions) => {
      const active = connectionContext?.current()?.connection;
      return shared.execute(
        (connection, context) => operation(active ?? connection, context),
        executeOptions,
      );
    },
  };

  const writes: ConnectionProvider<SQLiteConnectionType> = {
    ...shared,
    acquire: async (acquireOptions) => {
      if (connectionContext?.current()) return shared.acquire(acquireOptions);

      shared.ensureOpen();
      const release = await writerGuard.acquire(acquireOptions);
      try {
        const connection = await shared.acquire(acquireOptions);
        return acquiredConnection(connection, async () => {
          await connection.close();
          release();
        });
      } catch (error) {
        release();
        throw error;
      }
    },
    execute: (operation, executeOptions) =>
      connectionContext?.current()
        ? reads.execute(operation, executeOptions)
        : writerGuard.execute(
            (context) =>
              shared.execute((connection) => {
                const run = () => operation(connection, context);
                return connectionContext
                  ? connectionContext.run({ connection }, run)
                  : run();
              }, executeOptions),
            executeOptions,
          ),
    stop: async (stopOptions) => {
      await writerGuard.stop(stopOptions);
      await shared.stop(stopOptions);
    },
  };

  const writesOfOneConnection =
    (): ConnectionProvider<SQLiteConnectionType> => {
      let transactionConnection: Promise<SQLiteConnectionType> | undefined;

      return {
        ...writes,
        acquire: async (acquireOptions) => {
          if (transactionConnection) {
            await transactionConnection;
            return shared.acquire(acquireOptions);
          }

          transactionConnection = writes.acquire(acquireOptions);
          try {
            const connection = await transactionConnection;
            return acquiredConnection(connection, async () => {
              transactionConnection = undefined;
              await connection.close();
            });
          } catch (error) {
            transactionConnection = undefined;
            throw error;
          }
        },
        execute: async (operation, executeOptions) => {
          if (!transactionConnection)
            return writes.execute(operation, executeOptions);
          await transactionConnection;
          return shared.execute(operation, executeOptions);
        },
      };
    };

  return {
    reads,
    writes,
    connection: async (connectionOptions) => {
      const connection = await shared.acquire(connectionOptions);
      const { execute, transaction, withTransaction } = connectionPoolFrom({
        driverType: options.driverType,
        reads,
        writes: writesOfOneConnection(),
      });
      return acquiredConnection<SQLiteConnectionType>(
        { ...connection, execute, transaction, withTransaction },
        connection.close,
      );
    },
  };
};

export const sqlite3SingletonPool = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: SQLite3SingletonPoolOptions<SQLiteConnectionType>,
): ConnectionPool<SQLiteConnectionType> => {
  const { reads, writes, connection } = sqlite3WriterConnection(options);

  return {
    ...connectionPoolFrom({ driverType: options.driverType, reads, writes }),
    connection,
  };
};
