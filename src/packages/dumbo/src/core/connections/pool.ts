import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
  rejectSQLTimeouts,
  sqlExecutorRunBy,
  type SQLTimeouts,
  type WithSQLExecutor,
} from '../execute';
import type { AbortContext } from '../taskProcessing';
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
  WithConnectionOptions,
} from './connection';
import {
  transactionOnLeasedConnection,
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
  close: (options?: PoolCloseOptions) => Promise<void>;
}

export type ConnectionPoolFactory<
  ConnectionPoolType extends ConnectionPool = ConnectionPool,
  ConnectionPoolOptions = unknown,
> = (options: ConnectionPoolOptions) => ConnectionPoolType;

type ConnectionContext<ConnectionType extends AnyConnection> = AbortContext & {
  timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
};

type LeaseOptions<ConnectionType extends AnyConnection> = WithConnectionOptions<
  InferTimeoutsFromConnection<ConnectionType>
>;

export type ConnectionSource<ConnectionType extends AnyConnection> = {
  ensureOpen: () => void;
  lease: (options?: LeaseOptions<ConnectionType>) => Promise<ConnectionType>;
  use: <Result>(
    operation: (
      connection: ConnectionType,
      context: AbortContext,
    ) => Promise<Result>,
    options?: LeaseOptions<ConnectionType>,
  ) => Promise<Result>;
  stop: (options?: PoolCloseOptions) => Promise<void>;
};

type SetConnectionTimeouts<ConnectionType extends AnyConnection> = (
  connection: ConnectionType,
  context: ConnectionContext<ConnectionType>,
) => Promise<ConnectionType>;

export const leasedConnection = <ConnectionType extends AnyConnection>(
  connection: ConnectionType,
  giveBack: () => void | Promise<void>,
): ConnectionType => {
  let closing: Promise<void> | undefined;
  const ensureNotClosed = () => {
    if (closing)
      throw new InvalidOperationError('Connection has already been closed');
  };

  return {
    ...connection,
    open: async (context?: AbortContext) => {
      ensureNotClosed();
      return connection.open(context);
    },
    execute: sqlExecutorRunBy(async (query) => {
      ensureNotClosed();
      return query(connection.execute);
    }),
    transaction: (options) => {
      ensureNotClosed();
      return connection.transaction(options);
    },
    withTransaction: async (handle, options) => {
      ensureNotClosed();
      return connection.withTransaction(handle, options);
    },
    close: () => (closing ??= Promise.resolve(giveBack())),
  };
};

export const connectionWithTimeouts = <ConnectionType extends AnyConnection>(
  connection: ConnectionType,
  timeouts: InferTimeoutsFromConnection<ConnectionType> | undefined,
  restoreTimeouts: () => Promise<void>,
): ConnectionType => {
  let closing: Promise<void> | undefined;
  return {
    ...connection,
    _connectionOptions: {
      ...connection._connectionOptions,
      timeouts: mergeSQLTimeouts<SQLTimeouts>(
        connection._connectionOptions.timeouts,
        timeouts,
      ),
    },
    close: () => (closing ??= restoreTimeouts()),
  };
};

const withTimeoutsPerLease = <ConnectionType extends AnyConnection>(
  source: ConnectionSource<ConnectionType>,
  setTimeouts?: SetConnectionTimeouts<ConnectionType>,
): ConnectionSource<ConnectionType> => ({
  ...source,
  lease: async (options) => {
    const timeouts = options?.timeouts;
    if (timeouts === undefined) return source.lease(options);
    if (!setTimeouts) return rejectSQLTimeouts(timeouts) as never;

    const leased = await source.lease(options);
    try {
      const scoped = await setTimeouts(leased, {
        abort: Abort.from(options),
        timeouts,
      });
      return leasedConnection(scoped, async () => {
        await scoped.close();
        await leased.close();
      });
    } catch (error) {
      await leased.close();
      throw error;
    }
  },
  use: async (operation, options) => {
    const timeouts = options?.timeouts;
    if (timeouts === undefined) return source.use(operation, options);
    if (!setTimeouts) return rejectSQLTimeouts(timeouts) as never;

    return source.use(async (connection, context) => {
      const scoped = await setTimeouts(connection, { ...context, timeouts });
      try {
        return await operation(scoped, context);
      } finally {
        await scoped.close();
      }
    }, options);
  },
});

const newConnections = <ConnectionType extends AnyConnection>(
  getConnection: (context: ConnectionContext<ConnectionType>) => ConnectionType,
  close: () => Promise<void>,
): ConnectionSource<ConnectionType> => {
  const lease: ConnectionSource<ConnectionType>['lease'] = (options) =>
    new Promise((resolve) => {
      Abort.throwIfAborted(options);
      const connection = getConnection({
        abort: Abort.from(options),
        timeouts: options?.timeouts,
      });
      resolve(leasedConnection(connection, () => connection.close()));
    });

  return {
    ensureOpen: () => {},
    lease,
    use: async (operation, options) => {
      const connection = await lease(options);
      try {
        return await operation(connection, { abort: Abort.from(options) });
      } finally {
        await connection.close();
      }
    },
    stop: close,
  };
};

const suppliedConnection = <ConnectionType extends AnyConnection>(
  connection: ConnectionType,
): ConnectionSource<ConnectionType> => ({
  ensureOpen: () => {},
  lease: (options) =>
    Abort.rejectIfAborted(options) ??
    Promise.resolve(leasedConnection(connection, () => {})),
  use: async (operation, options) => {
    Abort.throwIfAborted(options);
    return operation(connection, { abort: Abort.from(options) });
  },
  stop: () => Promise.resolve(),
});

const closable = (poolName: string, stop: ConnectionPool['close']) => {
  let closed = false;
  return {
    ensureOpen: () => {
      if (closed)
        throw new InvalidOperationError(
          `${poolName} connection pool has been closed`,
        );
    },
    stop: async (options?: PoolCloseOptions) => {
      if (closed) return;
      closed = true;
      await stop(options);
    },
  };
};

export const sharedConnection = <ConnectionType extends AnyConnection>(
  options: Omit<SingletonConnectionPoolOptions<ConnectionType>, 'driverType'>,
): ConnectionSource<ConnectionType> => {
  const { getConnection, closeConnection } = options;
  const guard = guardConcurrentAccess();
  let connecting: Promise<ConnectionType> | undefined;
  const connect = (context: AbortContext) =>
    (connecting ??= Promise.resolve(getConnection(context)));

  const { ensureOpen, stop } = closable('Singleton', async (closeOptions) => {
    await guard.stop(closeOptions);
    const connection = await connecting;
    if (!connection) return;
    await (closeConnection ? closeConnection(connection) : connection.close());
  });

  return withTimeoutsPerLease({
    ensureOpen,
    lease: async (leaseOptions) => {
      ensureOpen();
      return guard.execute(
        async (context) => leasedConnection(await connect(context), () => {}),
        leaseOptions,
      );
    },
    use: async (operation, leaseOptions) => {
      ensureOpen();
      return guard.execute(
        async (context) => operation(await connect(context), context),
        leaseOptions,
      );
    },
    stop,
  });
};

export const boundedConnections = <ConnectionType extends AnyConnection>(
  options: Omit<
    CreateBoundedConnectionPoolOptions<ConnectionType>,
    'driverType'
  >,
): ConnectionSource<ConnectionType> => {
  const guard = guardBoundedAccess(options.getConnection, {
    maxResources: options.maxConnections,
    reuseResources: true,
    closeResource: (connection) => connection.close(),
  });
  const { ensureOpen, stop } = closable('Bounded', guard.stop);

  return withTimeoutsPerLease(
    {
      ensureOpen,
      lease: async (leaseOptions) => {
        ensureOpen();
        const connection = await guard.acquire(leaseOptions);
        return leasedConnection(connection, () => guard.release(connection));
      },
      use: async (operation, leaseOptions) => {
        ensureOpen();
        return guard.execute(operation, leaseOptions);
      },
      stop,
    },
    options.setTimeouts,
  );
};

export const connectionPoolFrom = <ConnectionType extends AnyConnection>({
  driverType,
  writes,
  reads = writes,
}: {
  driverType: ConnectionType['driverType'];
  writes: ConnectionSource<ConnectionType>;
  reads?: ConnectionSource<ConnectionType>;
}): ConnectionPool<ConnectionType> => {
  const sourceFor = (options?: { readonly?: boolean }) =>
    options?.readonly ? reads : writes;

  return {
    driverType,
    connection: (options) => sourceFor(options).lease(options),
    withConnection: (handle, options) =>
      sourceFor(options).use(handle, options),
    execute: sqlExecutorRunBy((query, options, access) =>
      (access === 'read' ? reads : writes).use(
        (connection) => query(connection.execute),
        { abort: options?.abort },
      ),
    ),
    transaction: (options) => {
      writes.ensureOpen();
      return transactionOnLeasedConnection<ConnectionType>(
        driverType,
        writes.lease,
        options,
      );
    },
    withTransaction: (handle, options) =>
      writes.use(
        (connection, context) => {
          const withTransaction =
            connection.withTransaction as WithDatabaseTransactionFactory<ConnectionType>['withTransaction'];
          return withTransaction(
            (transaction) => handle(transaction, context),
            options,
          );
        },
        { abort: Abort.from(options) },
      ),
    close: writes.stop,
  };
};

export type AmbientConnectionPoolOptions<ConnectionType extends AnyConnection> =
  {
    driverType: ConnectionType['driverType'];
    connection: ConnectionType;
    setTimeouts?: SetConnectionTimeouts<ConnectionType>;
  };

export const createAmbientConnectionPool = <
  ConnectionType extends AnyConnection,
>({
  driverType,
  connection,
  setTimeouts,
}: AmbientConnectionPoolOptions<ConnectionType>): ConnectionPool<ConnectionType> =>
  connectionPoolFrom({
    driverType,
    writes: withTimeoutsPerLease(suppliedConnection(connection), setTimeouts),
  });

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
): ConnectionPool<ConnectionType> =>
  connectionPoolFrom({
    driverType: options.driverType,
    writes: sharedConnection(options),
  });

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
): ConnectionPool<ConnectionType> =>
  connectionPoolFrom({
    driverType: options.driverType,
    writes: boundedConnections(options),
  });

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

export type CreateConnectionPoolOptions<ConnectionType extends AnyConnection> =
  {
    driverType: ConnectionType['driverType'];
    getConnection: (
      context: ConnectionContext<ConnectionType>,
    ) => ConnectionType;
    close?: () => Promise<void>;
  };

export const createConnectionPool = <ConnectionType extends AnyConnection>({
  driverType,
  getConnection,
  close = () => Promise.resolve(),
}: CreateConnectionPoolOptions<ConnectionType>): ConnectionPool<ConnectionType> =>
  connectionPoolFrom({
    driverType,
    writes: newConnections(getConnection, close),
  });
