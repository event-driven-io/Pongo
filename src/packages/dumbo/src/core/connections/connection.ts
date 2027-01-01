import type { DatabaseDriverType } from '../drivers';
import {
  sqlExecutor,
  type DbSQLExecutor,
  type DbSQLExecutorOptions,
  type SQLExecutorCapabilities,
  type SQLExplain,
  type WithSQLExecutor,
} from '../execute';
import type { SQLTimeouts } from '../execute/timeouts';
import type { JSONSerializer } from '../serializer';
import { Abort, type AbortContext, type AbortOptions } from '../taskProcessing';
import { tracer } from '../tracing';
import type {
  AnyDatabaseTransaction,
  DatabaseTransactionOptions,
  InferTransactionOptionsFromTransaction,
  WithDatabaseTransactionFactory,
} from './transaction';

export type ConnectionTypes<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  DbClient = unknown,
  TransactionType extends AnyDatabaseTransaction = AnyDatabaseTransaction,
  ConnectionOptionsType extends DatabaseConnectionOptions<DriverType> =
    DatabaseConnectionOptions<DriverType>,
  Explain extends SQLExplain = SQLExplain,
> = {
  driverType: DriverType;
  dbClient: DbClient;
  transaction: TransactionType;
  connectionOptions: ConnectionOptionsType;
  explain: Explain;
};

export interface Connection<
  Self extends AnyConnection = AnyConnection,
  Types extends ConnectionTypes = ConnectionTypes,
>
  extends
    WithSQLExecutor<
      SQLExecutorCapabilities<
        NonNullable<Types['connectionOptions']['timeouts']>,
        Types['explain']
      >
    >,
    WithDatabaseTransactionFactory<Self> {
  driverType: Types['driverType'];
  open: (context?: AbortContext) => Promise<Types['dbClient']>;
  close: () => Promise<void>;
  _connectionOptions: Types['connectionOptions'];
  _types?: Types;
}

export type AnyConnection<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
> = Connection<AnyConnection<DriverType>, ConnectionTypes<DriverType>>;

export type DatabaseConnectionOptions<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Timeouts extends SQLTimeouts = SQLTimeouts,
  TransactionOptionsType extends DatabaseTransactionOptions<Timeouts> =
    DatabaseTransactionOptions<Timeouts>,
> = {
  driverType?: DriverType;
  timeouts?: Timeouts | undefined;
  transactionOptions?: TransactionOptionsType;
};

export type InferConnectionTypes<C extends AnyConnection> = NonNullable<
  C['_types']
>;

export type InferConnectionOptionsFromConnection<C extends AnyConnection> =
  InferConnectionTypes<C>['connectionOptions'];

export type InferTimeoutsFromConnection<C extends AnyConnection> = NonNullable<
  InferConnectionOptionsFromConnection<C>['timeouts']
>;

export type InferExplainFromConnection<C extends AnyConnection> =
  InferConnectionTypes<C>['explain'];

export type InferExecutorCapabilitiesFromConnection<C extends AnyConnection> =
  SQLExecutorCapabilities<
    InferTimeoutsFromConnection<C>,
    InferExplainFromConnection<C>
  >;

export type InferDriverTypeFromConnection<C extends AnyConnection> =
  C['driverType'];

export type InferDbClientFromConnection<C extends AnyConnection> =
  InferConnectionTypes<C>['dbClient'];

export type InferTransactionFromConnection<C extends AnyConnection> =
  InferConnectionTypes<C>['transaction'];

export type InferTransactionOptionsFromConnection<C extends AnyConnection> =
  InferTransactionOptionsFromTransaction<InferTransactionFromConnection<C>>;

export type ConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
> = {
  driverType?: ConnectionType['driverType'];
  timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
  transactionOptions?: InferTransactionOptionsFromConnection<ConnectionType>;
};

export type ConnectionFactory<
  ConnectionType extends AnyConnection = AnyConnection,
> = (options: ConnectionOptions<ConnectionType>) => ConnectionType;

export type WithConnectionOptions<Timeouts extends SQLTimeouts = never> =
  AbortOptions & {
    readonly?: boolean;
    timeouts?: Timeouts | undefined;
  };

export interface WithConnectionFactory<
  ConnectionType extends AnyConnection = AnyConnection,
> {
  connection: (
    options?: Omit<
      WithConnectionOptions<InferTimeoutsFromConnection<ConnectionType>>,
      'timeouts'
    >,
  ) => Promise<ConnectionType>;

  withConnection<Result = unknown>(
    this: void,
    handle: (
      connection: ConnectionType,
      context: AbortContext,
    ) => Promise<Result>,
    options?: WithConnectionOptions<
      InferTimeoutsFromConnection<ConnectionType>
    >,
  ): Promise<Result>;
}

export type ConnectionTransactionFactory<
  ConnectionType extends AnyConnection = AnyConnection,
> = (
  connect: (
    context?: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>,
  connection: () => ConnectionType,
) => WithDatabaseTransactionFactory<ConnectionType>;

export type ConnectionSQLExecutor<ConnectionType extends AnyConnection> =
  DbSQLExecutor<
    InferDriverTypeFromConnection<ConnectionType>,
    InferDbClientFromConnection<ConnectionType>,
    InferExecutorCapabilitiesFromConnection<ConnectionType>
  >;

type InferredConnection<ConnectionType extends AnyConnection> = Connection<
  ConnectionType,
  InferConnectionTypes<ConnectionType>
>;

export type CreateConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  connect: (
    context: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: (client: InferDbClientFromConnection<ConnectionType>) => Promise<void>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (
    options: DbSQLExecutorOptions,
  ) => ConnectionSQLExecutor<ConnectionType>;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export type CreateAmbientConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  client: InferDbClientFromConnection<ConnectionType>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (
    options: DbSQLExecutorOptions,
  ) => ConnectionSQLExecutor<ConnectionType>;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export const createAmbientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  options: CreateAmbientConnectionOptions<ConnectionType>,
): ConnectionType => {
  const { driverType, client, executor, serializer, transactionFactory } =
    options;

  const clientPromise = Promise.resolve(client);
  const closePromise = Promise.resolve();
  const open = (context?: AbortContext) => {
    Abort.throwIfAborted(context);
    return clientPromise;
  };
  const close = () => closePromise;

  const connection: InferredConnection<ConnectionType> = {
    driverType,
    open,
    close,
    ...transactionFactory(open, () => typedConnection),
    execute: sqlExecutor(executor({ serializer }), { connect: open }),
    _connectionOptions: options.connectionOptions ?? {},
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};

export type CreateSingletonConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  connect: (
    context: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: (client: InferDbClientFromConnection<ConnectionType>) => Promise<void>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (
    options: DbSQLExecutorOptions,
  ) => ConnectionSQLExecutor<ConnectionType>;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export const createSingletonConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  options: CreateSingletonConnectionOptions<ConnectionType>,
): ConnectionType => {
  const {
    driverType,
    connect,
    close,
    executor,
    serializer,
    transactionFactory,
  } = options;

  let client: InferDbClientFromConnection<ConnectionType> | null = null;
  let connectPromise: Promise<
    InferDbClientFromConnection<ConnectionType>
  > | null = null;

  const getClient = async (context?: AbortContext) => {
    Abort.throwIfAborted(context);
    if (client) return client;
    if (!connectPromise) {
      connectPromise = connect(context ?? { abort: Abort.never }).then((c) => {
        client = c;
        return c;
      });
    }
    return connectPromise;
  };

  const connection: InferredConnection<ConnectionType> = {
    driverType,
    open: getClient,
    close: () => (client ? close(client) : Promise.resolve()),
    ...transactionFactory(getClient, () => typedConnection),
    execute: sqlExecutor(executor({ serializer }), { connect: getClient }),
    _connectionOptions: options.connectionOptions ?? {},
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};

export type CreateTransientConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  open: (
    context?: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: () => Promise<void>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (
    options: DbSQLExecutorOptions,
  ) => ConnectionSQLExecutor<ConnectionType>;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export const createTransientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  options: CreateTransientConnectionOptions<ConnectionType>,
): ConnectionType => {
  const { driverType, open, close, executor, serializer, transactionFactory } =
    options;
  const openIfNotAborted = (context?: AbortContext) => {
    Abort.throwIfAborted(context);
    return open(context);
  };

  const connection: InferredConnection<ConnectionType> = {
    driverType,
    open: openIfNotAborted,
    close,
    ...transactionFactory(openIfNotAborted, () => typedConnection),
    execute: sqlExecutor(executor({ serializer }), {
      connect: openIfNotAborted,
    }),
    _connectionOptions: options.connectionOptions ?? {},
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};

export const createConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  options: CreateConnectionOptions<ConnectionType>,
): ConnectionType => {
  const {
    driverType,
    connect,
    close,
    executor,
    serializer,
    transactionFactory,
  } = options;

  let client: InferDbClientFromConnection<ConnectionType> | null = null;
  let connectPromise: Promise<
    InferDbClientFromConnection<ConnectionType>
  > | null = null;

  const getClient = async (context?: AbortContext) => {
    Abort.throwIfAborted(context);
    if (client) return client;
    if (!connectPromise) {
      connectPromise = connect(context ?? { abort: Abort.never }).then(
        (c) => {
          client = c;
          return c;
        },
        (error) => {
          connectPromise = null;
          throw error;
        },
      );
    }
    return connectPromise;
  };

  const connection: InferredConnection<ConnectionType> = {
    driverType,
    open: getClient,
    close: () => {
      if (client) return close(client);
      connectPromise?.then(
        (connected) =>
          close(connected).catch((error: unknown) =>
            tracer.warn('db:connection:close:error', { error }),
          ),
        () => {},
      );
      return Promise.resolve();
    },
    ...transactionFactory(getClient, () => typedConnection),
    execute: sqlExecutor(executor({ serializer }), { connect: getClient }),
    _connectionOptions: options.connectionOptions ?? {},
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};
