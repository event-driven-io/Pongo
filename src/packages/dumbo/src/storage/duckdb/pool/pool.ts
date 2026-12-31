import { DuckDBInstance } from '@duckdb/node-api';
import type { ConnectionPool, JSONSerializationOptions } from '../../../core';
import {
  createAmbientConnectionPool,
  createBoundedConnectionPool,
  JSONSerializer,
  rejectSQLTimeouts,
} from '../../../core';
import {
  duckdbConnection,
  DuckDBDriverType,
  type DuckDBClient,
  type DuckDBConnection,
} from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';
import type { DuckDBTransactionOptions } from '../transactions/transaction';

type DuckDBInstancePoolOptions = {
  fileName: string;
  readonly?: boolean;
  maxConnections?: number;
  instanceOptions?: Record<string, string>;
  timeouts?: never;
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
  readonly?: never;
  maxConnections?: never;
  instanceOptions?: never;
  timeouts?: never;
} & JSONSerializationOptions;

type DuckDBConnectionPoolOptions = {
  connection: DuckDBConnection;
  serializer?: never;
  serialization?: never;
  transactionOptions?: never;
  client?: never;
  fileName?: never;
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
        options.fileName,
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

export const duckdbPool = (options: DuckDBPoolOptions): DuckDBPool => {
  rejectSQLTimeouts(options.timeouts);

  if (options.connection)
    return createAmbientConnectionPool<DuckDBConnection>({
      driverType: DuckDBDriverType,
      connection: options.connection,
    });

  const serializer = options.serializer ?? JSONSerializer.from(options);

  if (options.client)
    return createAmbientConnectionPool<DuckDBConnection>({
      driverType: DuckDBDriverType,
      connection: duckdbConnection({
        client: options.client,
        serializer,
        transactionOptions: options.transactionOptions,
      }),
    });

  const instance = lazyInstance(options);

  const pool = createBoundedConnectionPool<DuckDBConnection>({
    driverType: DuckDBDriverType,
    maxConnections: options.maxConnections ?? DefaultDuckDBMaxConnections,
    getConnection: async (context) => {
      const connection = duckdbConnection({
        connect: async () => (await instance.get()).connect(),
        serializer,
        transactionOptions: options.transactionOptions,
      });
      await connection.open(context);
      return connection;
    },
  });

  return {
    ...pool,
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
