import { InvalidOperationError } from '../errors';
import {
  executeInNewConnection,
  mergeSQLTimeouts,
  rejectSQLTimeouts,
  sqlExecutorInConnection,
  type WithSQLExecutor,
} from '../execute';
import type { AbortContext, AbortOptions } from '../taskProcessing';
import {
  Abort,
  guardBoundedAccess,
  guardConcurrentAccess,
} from '../taskProcessing';
import type {
  AnyConnection,
  InferDbClientFromConnection,
  InferExecutorCapabilitiesFromConnection,
  InferTimeoutsFromConnection,
  WithConnectionFactory,
} from './connection';
import {
  transactionFactoryWithConnection,
  type WithDatabaseTransactionFactory,
} from './transaction';

export type PoolCloseOptions = {
  force?: boolean;
  closeDeadline?: number;
};

export interface ConnectionPool<
  ConnectionType extends AnyConnection = AnyConnection,
>
  extends
    WithSQLExecutor<InferExecutorCapabilitiesFromConnection<ConnectionType>>,
    WithConnectionFactory<ConnectionType>,
    WithDatabaseTransactionFactory<ConnectionType> {
  driverType: ConnectionType['driverType'];
  maxConnections: number;
  close: (options?: PoolCloseOptions) => Promise<void>;
}

export type ConnectionPoolFactory<
  ConnectionPoolType extends ConnectionPool = ConnectionPool,
  ConnectionPoolOptions = unknown,
> = (options: ConnectionPoolOptions) => ConnectionPoolType;

type ConnectionContext<ConnectionType extends AnyConnection> = AbortContext & {
  timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
};

type SetConnectionTimeouts<ConnectionType extends AnyConnection> = (
  connection: ConnectionType,
  context: ConnectionContext<ConnectionType>,
) => Promise<ConnectionType>;

export const wrapPooledConnection = <ConnectionType extends AnyConnection>(
  connection: ConnectionType,
  onClose: () => void | Promise<void>,
): ConnectionType => {
  let closePromise: Promise<void> | null = null;
  const throwIfClosed = () => {
    if (closePromise)
      throw new InvalidOperationError('Connection has already been closed');
  };

  return {
    ...connection,
    open: async (context?: AbortContext) => {
      throwIfClosed();
      return connection.open(context);
    },
    execute: sqlExecutorInConnection(async (handle) => {
      throwIfClosed();
      return handle(connection);
    }),
    transaction: (options) => {
      throwIfClosed();
      return connection.transaction(options);
    },
    withTransaction: async (handle, options) => {
      throwIfClosed();
      return connection.withTransaction(handle, options);
    },
    close: () => (closePromise ??= Promise.resolve(onClose())),
  };
};

const connectionFactoryWithNewConnection = <
  ConnectionType extends AnyConnection,
>(
  getConnection: (context: ConnectionContext<ConnectionType>) => ConnectionType,
): WithConnectionFactory<ConnectionType> => {
  const connection: WithConnectionFactory<ConnectionType>['connection'] = (
    options,
  ) => {
    Abort.throwIfAborted(options);
    const newConnection = getConnection({
      abort: Abort.from(options),
      timeouts: options?.timeouts,
    });
    return Promise.resolve(
      wrapPooledConnection(newConnection, newConnection.close),
    );
  };

  return {
    connection,
    withConnection: (handle, options) =>
      executeInNewConnection(
        (newConnection) =>
          handle(newConnection, { abort: Abort.from(options) }),
        { ...options, connection: () => connection(options) },
      ),
  };
};

const connectionFactoryWithTimeouts = <ConnectionType extends AnyConnection>(
  { connection, withConnection }: WithConnectionFactory<ConnectionType>,
  options: {
    setTimeouts?: SetConnectionTimeouts<ConnectionType> | undefined;
    timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
  },
): WithConnectionFactory<ConnectionType> => {
  const { setTimeouts } = options;
  const timeoutsFor = (perCall?: {
    timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
  }) => {
    if (!setTimeouts) rejectSQLTimeouts(perCall?.timeouts);
    return mergeSQLTimeouts<InferTimeoutsFromConnection<ConnectionType>>(
      options.timeouts,
      perCall?.timeouts,
    );
  };

  return {
    connection: async (connectionOptions) => {
      const timeouts = timeoutsFor(connectionOptions);
      const pooled = await connection(connectionOptions);
      if (!timeouts || !setTimeouts) return pooled;

      try {
        const scoped = await setTimeouts(pooled, {
          abort: Abort.from(connectionOptions),
          timeouts,
        });
        return wrapPooledConnection(scoped, async () => {
          try {
            await scoped.close();
          } finally {
            await pooled.close();
          }
        });
      } catch (error) {
        await pooled.close();
        throw error;
      }
    },
    withConnection: async (handle, connectionOptions) => {
      const timeouts = timeoutsFor(connectionOptions);
      if (!timeouts || !setTimeouts)
        return withConnection(handle, connectionOptions);

      return withConnection(
        (pooled, context) =>
          executeInNewConnection((scoped) => handle(scoped, context), {
            ...context,
            connection: () => setTimeouts(pooled, { ...context, timeouts }),
          }),
        connectionOptions,
      );
    },
  };
};

export type CreateConnectionPoolOptions<ConnectionType extends AnyConnection> =
  {
    driverType: ConnectionType['driverType'];
    close?: ConnectionPool<ConnectionType>['close'];
  } & (
    | {
        getConnection: (
          context: ConnectionContext<ConnectionType>,
        ) => ConnectionType;
        maxConnections?: number;
      }
    | (WithConnectionFactory<ConnectionType> & { maxConnections: number })
  );

export const createConnectionPool = <ConnectionType extends AnyConnection>(
  pool: CreateConnectionPoolOptions<ConnectionType>,
): ConnectionPool<ConnectionType> => {
  const {
    driverType,
    maxConnections = Infinity,
    close = () => Promise.resolve(),
  } = pool;
  const { connection, withConnection } =
    'getConnection' in pool
      ? connectionFactoryWithNewConnection(pool.getConnection)
      : pool;

  return {
    driverType,
    maxConnections,
    connection,
    withConnection,
    close,
    execute: sqlExecutorInConnection(withConnection),
    ...transactionFactoryWithConnection(driverType, withConnection),
  };
};

export type AmbientConnectionPoolOptions<ConnectionType extends AnyConnection> =
  {
    driverType: ConnectionType['driverType'];
    connection: ConnectionType;
    setTimeouts?: SetConnectionTimeouts<ConnectionType>;
    timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
  };

export const createAmbientConnectionPool = <
  ConnectionType extends AnyConnection,
>(
  options: AmbientConnectionPoolOptions<ConnectionType>,
): ConnectionPool<ConnectionType> => {
  const { driverType, connection } = options;

  return createConnectionPool({
    driverType,
    maxConnections: 1,
    ...connectionFactoryWithTimeouts<ConnectionType>(
      {
        connection: (connectionOptions) => {
          Abort.throwIfAborted(connectionOptions);
          return Promise.resolve(wrapPooledConnection(connection, () => {}));
        },
        withConnection: async (handle, connectionOptions) => {
          Abort.throwIfAborted(connectionOptions);
          return handle(connection, { abort: Abort.from(connectionOptions) });
        },
      },
      options,
    ),
  });
};

export type SingletonConnectionPoolOptions<
  ConnectionType extends AnyConnection,
> = {
  driverType: ConnectionType['driverType'];
  getConnection: (
    context: AbortContext,
  ) => ConnectionType | Promise<ConnectionType>;
  closeConnection?: (connection: ConnectionType) => void | Promise<void>;
};

export const createSingletonConnectionPool = <
  ConnectionType extends AnyConnection,
>(
  options: SingletonConnectionPoolOptions<ConnectionType>,
): ConnectionPool<ConnectionType> => {
  const { driverType, getConnection } = options;

  let connectionPromise: Promise<ConnectionType> | null = null;
  let closed = false;
  const operationGuard = guardConcurrentAccess();

  const closedError = () =>
    new InvalidOperationError('Singleton connection pool has been closed');

  const executeIfOpen = async <Result>(
    operation: (context: AbortContext) => Promise<Result>,
    operationOptions?: AbortOptions,
  ): Promise<Result> => {
    if (closed) throw closedError();
    return operationGuard.execute(operation, operationOptions);
  };

  const getExistingOrNewConnection = (context: AbortContext) =>
    (connectionPromise ??= Promise.resolve(getConnection(context)).catch(
      (error) => {
        connectionPromise = null;
        throw error;
      },
    ));

  const pool = createConnectionPool<ConnectionType>({
    driverType,
    maxConnections: 1,
    ...connectionFactoryWithTimeouts<ConnectionType>(
      {
        connection: (connectionOptions) =>
          executeIfOpen(
            async (context) =>
              wrapPooledConnection(
                await getExistingOrNewConnection(context),
                () => {},
              ),
            connectionOptions,
          ),
        withConnection: (handle, connectionOptions) =>
          executeIfOpen(
            async (context) =>
              handle(await getExistingOrNewConnection(context), context),
            connectionOptions,
          ),
      },
      {},
    ),
    close: async (closeOptions) => {
      if (closed) return;
      closed = true;
      await operationGuard.stop(closeOptions);

      if (!connectionPromise) return;
      const connection = await connectionPromise;
      await (options.closeConnection
        ? options.closeConnection(connection)
        : connection.close());
    },
  });

  return {
    ...pool,
    transaction: (transactionOptions) => {
      if (closed) throw closedError();
      return pool.transaction(transactionOptions);
    },
  };
};

export type CreateBoundedConnectionPoolOptions<
  ConnectionType extends AnyConnection,
> = {
  driverType: ConnectionType['driverType'];
  getConnection: (
    context: AbortContext,
  ) => ConnectionType | Promise<ConnectionType>;
  maxConnections: number;
  setTimeouts?: SetConnectionTimeouts<ConnectionType>;
};

export const createBoundedConnectionPool = <
  ConnectionType extends AnyConnection,
>(
  options: CreateBoundedConnectionPoolOptions<ConnectionType>,
): ConnectionPool<ConnectionType> => {
  const { driverType, maxConnections } = options;

  const guardMaxConnections = guardBoundedAccess(options.getConnection, {
    maxResources: maxConnections,
    reuseResources: true,
    closeResource: (connection) => connection.close(),
  });

  let closed = false;

  const closedError = () =>
    new InvalidOperationError('Bounded connection pool has been closed');

  const ensureOpen = () => {
    if (closed) throw closedError();
  };

  const pool = createConnectionPool<ConnectionType>({
    driverType,
    maxConnections,
    ...connectionFactoryWithTimeouts<ConnectionType>(
      {
        connection: async (connectionOptions) => {
          ensureOpen();
          const connection =
            await guardMaxConnections.acquire(connectionOptions);
          return wrapPooledConnection(connection, () =>
            guardMaxConnections.release(connection),
          );
        },
        withConnection: async (handle, connectionOptions) => {
          ensureOpen();
          return guardMaxConnections.execute(handle, connectionOptions);
        },
      },
      options,
    ),
    close: async (closeOptions) => {
      if (closed) return;
      closed = true;
      await guardMaxConnections.stop(closeOptions);
    },
  });

  return {
    ...pool,
    transaction: (transactionOptions) => {
      ensureOpen();
      return pool.transaction(transactionOptions);
    },
  };
};

export type SingletonClientConnectionPoolOptions<
  ConnectionType extends AnyConnection,
> = {
  driverType: ConnectionType['driverType'];
  dbClient: InferDbClientFromConnection<ConnectionType>;
  connectionFactory: (options: {
    dbClient: InferDbClientFromConnection<ConnectionType>;
  }) => ConnectionType;
};

export const createSingletonClientConnectionPool = <
  ConnectionType extends AnyConnection,
>(
  options: SingletonClientConnectionPoolOptions<ConnectionType>,
): ConnectionPool<ConnectionType> => {
  const { driverType, dbClient } = options;

  return createSingletonConnectionPool({
    getConnection: () => options.connectionFactory({ dbClient }),
    driverType,
  });
};

export type CreateAlwaysNewConnectionPoolOptions<
  ConnectionType extends AnyConnection,
  ConnectionOptions extends Record<string, unknown> | undefined = undefined,
> = ConnectionOptions extends undefined
  ? {
      driverType: ConnectionType['driverType'];
      getConnection: (context: AbortContext) => ConnectionType;
      connectionOptions?: never;
    }
  : {
      driverType: ConnectionType['driverType'];
      getConnection: (
        options: ConnectionOptions,
        context: AbortContext,
      ) => ConnectionType;
      connectionOptions: ConnectionOptions;
    };

export const createAlwaysNewConnectionPool = <
  ConnectionType extends AnyConnection,
  ConnectionOptions extends Record<string, unknown> | undefined = undefined,
>(
  options: CreateAlwaysNewConnectionPoolOptions<
    ConnectionType,
    ConnectionOptions
  >,
): ConnectionPool<ConnectionType> => {
  const { driverType, getConnection, connectionOptions } = options;

  return createConnectionPool({
    driverType,
    getConnection: (context) =>
      connectionOptions
        ? getConnection(connectionOptions, context)
        : getConnection(context),
  });
};
