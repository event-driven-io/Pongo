import {
  connectionPoolFrom,
  leasedConnection,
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

export const sqlite3WriterConnection = <
  SQLiteConnectionType extends AnySQLiteConnection,
>(
  options: SQLite3SingletonPoolOptions<SQLiteConnectionType>,
): Record<'reads' | 'writes', ConnectionSource<SQLiteConnectionType>> &
  Pick<ConnectionPool<SQLiteConnectionType>, 'connection'> => {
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
    lease: async (leaseOptions) => {
      if (connectionContext?.current()) return shared.lease(leaseOptions);

      shared.ensureOpen();
      const release = await writerGuard.acquire(leaseOptions);
      try {
        return leasedConnection(await shared.lease(leaseOptions), release);
      } catch (error) {
        release();
        throw error;
      }
    },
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

  const writesOfOneConnection = (): ConnectionSource<SQLiteConnectionType> => {
    let transactionLease: Promise<SQLiteConnectionType> | undefined;

    return {
      ...writes,
      lease: async (leaseOptions) => {
        if (transactionLease) {
          await transactionLease;
          return shared.lease(leaseOptions);
        }

        transactionLease = writes.lease(leaseOptions);
        try {
          const connection = await transactionLease;
          return leasedConnection(connection, async () => {
            transactionLease = undefined;
            await connection.close();
          });
        } catch (error) {
          transactionLease = undefined;
          throw error;
        }
      },
      use: async (operation, useOptions) => {
        if (!transactionLease) return writes.use(operation, useOptions);
        await transactionLease;
        return shared.use(operation, useOptions);
      },
    };
  };

  return {
    reads,
    writes,
    connection: async (connectionOptions) => {
      const connection = await shared.lease(connectionOptions);
      const { execute, transaction, withTransaction } = connectionPoolFrom({
        driverType: options.driverType,
        reads,
        writes: writesOfOneConnection(),
      });
      return leasedConnection<SQLiteConnectionType>(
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
