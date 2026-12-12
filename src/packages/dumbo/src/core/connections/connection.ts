import type { SQLTimeouts } from '../execute/timeouts';
import type { DatabaseDriverType } from '../drivers';
import {
  sqlExecutor,
  type DbSQLExecutor,
  type DbSQLExecutorOptions,
  type SQLExecutorTypes,
  type SQLExplain,
  type WithSQLExecutor,
} from '../execute';
import type { JSONSerializer } from '../serializer';
import { Abort, type AbortContext, type AbortOptions } from '../taskProcessing';
import type {
  AnyDatabaseTransaction,
  DatabaseTransaction,
  DatabaseTransactionOptions,
  InferTransactionOptionsFromTransaction,
  WithDatabaseTransactionFactory,
} from './transaction';

export interface Connection<
  Self extends AnyConnection = AnyConnection,
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  DbClient = unknown,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TransactionType extends DatabaseTransaction<Self, any> = DatabaseTransaction<
    Self,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >,
  ConnectionOptionsType extends DatabaseConnectionOptions<DriverType> =
    DatabaseConnectionOptions<DriverType>,
  Explain extends SQLExplain = SQLExplain,
>
  extends
    WithSQLExecutor<
      SQLExecutorTypes<NonNullable<ConnectionOptionsType['timeouts']>, Explain>
    >,
    WithDatabaseTransactionFactory<Self> {
  driverType: DriverType;
  open: (context?: AbortContext) => Promise<DbClient>;
  close: () => Promise<void>;
  _connectionOptions: ConnectionOptionsType;
  _transactionType: TransactionType;
  _explain?: Explain;
}

export type AnyConnection = Connection<
  AnyConnection,
  DatabaseDriverType,
  unknown,
  AnyDatabaseTransaction,
  DatabaseConnectionOptions,
  SQLExplain
>;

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

export type InferConnectionOptionsFromConnection<C extends AnyConnection> =
  C extends {
    _connectionOptions: infer ConnectionOptionsType extends
      DatabaseConnectionOptions;
  }
    ? ConnectionOptionsType
    : never;

export type InferTimeoutsFromConnection<C extends AnyConnection> = NonNullable<
  InferConnectionOptionsFromConnection<C>['timeouts']
>;

export type InferExplainFromConnection<C extends AnyConnection> = NonNullable<
  C['_explain']
>;

export type InferExecutorTypesFromConnection<C extends AnyConnection> =
  SQLExecutorTypes<
    InferTimeoutsFromConnection<C>,
    InferExplainFromConnection<C>
  >;

export type InferDriverTypeFromConnection<C extends AnyConnection> =
  C['driverType'];

export type InferDbClientFromConnection<C extends AnyConnection> =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  C extends Connection<any, any, infer DC, any, any, any> ? DC : never;

export type InferTransactionFromConnection<C extends AnyConnection> =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  C extends Connection<any, any, any, infer DT, any, any> ? DT : never;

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
    InferExecutorTypesFromConnection<ConnectionType>
  >;

export type CreateConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  connect: (
    context: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: (client: InferDbClientFromConnection<ConnectionType>) => Promise<void>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (options: DbSQLExecutorOptions) => Executor;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export type CreateAmbientConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  client: InferDbClientFromConnection<ConnectionType>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (options: DbSQLExecutorOptions) => Executor;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export const createAmbientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
>(
  options: CreateAmbientConnectionOptions<ConnectionType, Executor>,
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

  const connection: Connection<
    ConnectionType,
    InferDriverTypeFromConnection<ConnectionType>,
    InferDbClientFromConnection<ConnectionType>,
    InferTransactionFromConnection<ConnectionType>,
    InferConnectionOptionsFromConnection<ConnectionType>,
    InferExplainFromConnection<ConnectionType>
  > = {
    driverType,
    open,
    close,
    ...transactionFactory(open, () => typedConnection),
    execute: sqlExecutor<
      InferDbClientFromConnection<ConnectionType>,
      Executor,
      InferExecutorTypesFromConnection<ConnectionType>
    >(executor({ serializer }), { connect: open }),
    _connectionOptions: (options.connectionOptions ??
      {}) as InferConnectionOptionsFromConnection<ConnectionType>,
    _transactionType:
      undefined as unknown as InferTransactionFromConnection<ConnectionType>,
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};

export type CreateSingletonConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  connect: (
    context: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: (client: InferDbClientFromConnection<ConnectionType>) => Promise<void>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (options: DbSQLExecutorOptions) => Executor;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export const createSingletonConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
>(
  options: CreateSingletonConnectionOptions<ConnectionType, Executor>,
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

  const connection: Connection<
    ConnectionType,
    InferDriverTypeFromConnection<ConnectionType>,
    InferDbClientFromConnection<ConnectionType>,
    InferTransactionFromConnection<ConnectionType>,
    InferConnectionOptionsFromConnection<ConnectionType>,
    InferExplainFromConnection<ConnectionType>
  > = {
    driverType,
    open: getClient,
    close: () => (client ? close(client) : Promise.resolve()),
    ...transactionFactory(getClient, () => typedConnection),
    execute: sqlExecutor<
      InferDbClientFromConnection<ConnectionType>,
      Executor,
      InferExecutorTypesFromConnection<ConnectionType>
    >(executor({ serializer }), { connect: getClient }),
    _connectionOptions: (options.connectionOptions ??
      {}) as InferConnectionOptionsFromConnection<ConnectionType>,
    _transactionType:
      undefined as unknown as InferTransactionFromConnection<ConnectionType>,
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};

export type CreateTransientConnectionOptions<
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
> = {
  driverType: InferDriverTypeFromConnection<ConnectionType>;
  open: (
    context?: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: () => Promise<void>;
  transactionFactory: ConnectionTransactionFactory<ConnectionType>;
  serializer: JSONSerializer;
  executor: (options: DbSQLExecutorOptions) => Executor;
  connectionOptions?: InferConnectionOptionsFromConnection<ConnectionType>;
};

export const createTransientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
>(
  options: CreateTransientConnectionOptions<ConnectionType, Executor>,
): ConnectionType => {
  const { driverType, open, close, executor, serializer, transactionFactory } =
    options;
  const openIfNotAborted = (context?: AbortContext) => {
    Abort.throwIfAborted(context);
    return open(context);
  };

  const connection: Connection<
    ConnectionType,
    InferDriverTypeFromConnection<ConnectionType>,
    InferDbClientFromConnection<ConnectionType>,
    InferTransactionFromConnection<ConnectionType>,
    InferConnectionOptionsFromConnection<ConnectionType>,
    InferExplainFromConnection<ConnectionType>
  > = {
    driverType,
    open: openIfNotAborted,
    close,
    ...transactionFactory(openIfNotAborted, () => typedConnection),
    execute: sqlExecutor<
      InferDbClientFromConnection<ConnectionType>,
      Executor,
      InferExecutorTypesFromConnection<ConnectionType>
    >(executor({ serializer }), {
      connect: openIfNotAborted,
    }),
    _connectionOptions: (options.connectionOptions ??
      {}) as InferConnectionOptionsFromConnection<ConnectionType>,
    _transactionType:
      undefined as unknown as InferTransactionFromConnection<ConnectionType>,
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};

export const createConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
  Executor extends ConnectionSQLExecutor<ConnectionType> =
    ConnectionSQLExecutor<ConnectionType>,
>(
  options: CreateConnectionOptions<ConnectionType, Executor>,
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

  const connection: Connection<
    ConnectionType,
    InferDriverTypeFromConnection<ConnectionType>,
    InferDbClientFromConnection<ConnectionType>,
    DatabaseTransaction<ConnectionType>,
    InferConnectionOptionsFromConnection<ConnectionType>,
    InferExplainFromConnection<ConnectionType>
  > = {
    driverType,
    open: getClient,
    close: () => (client ? close(client) : Promise.resolve()),
    ...transactionFactory(getClient, () => typedConnection),
    execute: sqlExecutor<
      InferDbClientFromConnection<ConnectionType>,
      Executor,
      InferExecutorTypesFromConnection<ConnectionType>
    >(executor({ serializer }), { connect: getClient }),
    _connectionOptions: (options.connectionOptions ??
      {}) as InferConnectionOptionsFromConnection<ConnectionType>,
    _transactionType:
      undefined as unknown as InferTransactionFromConnection<ConnectionType>,
  };

  const typedConnection = connection as unknown as ConnectionType;

  return typedConnection;
};
