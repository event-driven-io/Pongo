import { DuckDBInstance } from '@duckdb/node-api';
import type {
  AbortContext,
  ConnectionPool,
  JSONSerializationOptions,
} from '../../../core';
import {
  createAmbientConnectionPool,
  createBoundedConnectionPool,
  JSONSerializer,
  mergeSQLTimeouts,
  rejectSQLTimeouts,
} from '../../../core';
import {
  duckdbConnection,
  DuckDBDriverType,
  type DuckDBClient,
  type DuckDBConnection,
  type DuckDBTimeouts,
} from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';
import {
  restoreTimeouts,
  setTimeouts,
  validateDuckDBTimeouts,
} from '../execute/timeouts';
import type { DuckDBTransactionOptions } from '../transactions/transaction';

type DuckDBInstancePoolOptions = (
  | { fileName: string; connectionString?: never }
  | { connectionString: string; fileName?: never }
) & {
  readonly?: boolean;
  maxConnections?: number;
  instanceOptions?: Record<string, string>;
  timeouts?: DuckDBTimeouts | undefined;
  serializer?: JSONSerializer;
  transactionOptions?: DuckDBTransactionOptions;
  client?: never;
  connection?: never;
} & JSONSerializationOptions;

type DuckDBClientPoolOptions = {
  client: DuckDBClient;
  serializer?: JSONSerializer;
  transactionOptions?: DuckDBTransactionOptions;
  connection?: never;
  fileName?: never;
  connectionString?: never;
  readonly?: never;
  maxConnections?: never;
  instanceOptions?: never;
  timeouts?: DuckDBTimeouts | undefined;
} & JSONSerializationOptions;

type DuckDBConnectionPoolOptions = {
  connection: DuckDBConnection;
  serializer?: never;
  serialization?: never;
  transactionOptions?: never;
  client?: never;
  fileName?: never;
  connectionString?: never;
  readonly?: never;
  maxConnections?: never;
  instanceOptions?: never;
  timeouts?: never;
};

export type DuckDBPoolOptions =
  | DuckDBInstancePoolOptions
  | DuckDBClientPoolOptions
  | DuckDBConnectionPoolOptions;

export type DuckDBPool = ConnectionPool<DuckDBConnection>;

const toInstanceOptions = (
  options: DuckDBInstancePoolOptions,
): Record<string, string> => ({
  ...options.instanceOptions,
  ...(options.readonly ? { access_mode: 'READ_ONLY' } : {}),
});

const lazyInstance = (options: DuckDBInstancePoolOptions) => {
  let instance: Promise<DuckDBInstance> | undefined;

  const create = async (): Promise<DuckDBInstance> => {
    try {
      return await DuckDBInstance.fromCache(
        options.fileName ?? options.connectionString,
        toInstanceOptions(options),
      );
    } catch (error) {
      instance = undefined;
      throw mapDuckDBError(error);
    }
  };

  return {
    get: (): Promise<DuckDBInstance> => (instance ??= create()),
    close: async (): Promise<void> => {
      const created = await instance?.catch(() => undefined);
      instance = undefined;
      if (!created) return;
      try {
        created.closeSync();
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
  };
};

const DefaultDuckDBMaxConnections = 3;

const duckdbScopedConnection = async (
  connection: DuckDBConnection,
  { abort, timeouts }: AbortContext & { timeouts?: DuckDBTimeouts | undefined },
): Promise<DuckDBConnection> => {
  const client = await connection.open({ abort });
  const previous = await setTimeouts(client, timeouts);
  return {
    ...connection,
    _connectionOptions: {
      ...connection._connectionOptions,
      timeouts: mergeSQLTimeouts(
        connection._connectionOptions.timeouts,
        timeouts,
      ),
    },
    close: () => restoreTimeouts(client, previous),
  };
};

const ambientConnectionPool = (connection: DuckDBConnection): DuckDBPool =>
  createAmbientConnectionPool<DuckDBConnection>({
    driverType: DuckDBDriverType,
    connection,
    getConnection: (context) => duckdbScopedConnection(connection, context),
  });

export const duckdbPool = (options: DuckDBPoolOptions): DuckDBPool => {
  if (options.connection) {
    rejectSQLTimeouts(options.timeouts);
    return ambientConnectionPool(options.connection);
  }

  validateDuckDBTimeouts(options.timeouts);

  const serializer = options.serializer ?? JSONSerializer.from(options);

  if (options.client) {
    const connection = duckdbConnection({
      client: options.client,
      serializer,
      timeouts: options.timeouts,
      transactionOptions: options.transactionOptions,
    });
    return { ...ambientConnectionPool(connection), close: connection.close };
  }

  const instance = lazyInstance(options);

  const pool = createBoundedConnectionPool<DuckDBConnection>({
    driverType: DuckDBDriverType,
    maxConnections: options.maxConnections ?? DefaultDuckDBMaxConnections,
    getConnection: async (context) => {
      const connection = duckdbConnection({
        connect: async () => (await instance.get()).connect(),
        serializer,
        timeouts: options.timeouts,
        transactionOptions: options.transactionOptions,
      });
      await connection.open(context);
      return connection;
    },
  });

  return {
    ...pool,
    withConnection: (handle, connectionOptions) =>
      pool.withConnection(
        (connection, context) =>
          ambientConnectionPool(connection).withConnection(handle, {
            ...connectionOptions,
            ...context,
          }),
        { abort: connectionOptions?.abort },
      ),
    transaction: (transactionOptions) =>
      pool.transaction({
        ...options.transactionOptions,
        ...transactionOptions,
      }),
    close: async (closeOptions) => {
      try {
        await pool.close(closeOptions);
      } finally {
        await instance.close();
      }
    },
  };
};
