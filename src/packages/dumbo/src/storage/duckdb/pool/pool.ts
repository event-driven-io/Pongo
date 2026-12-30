import { DuckDBInstance } from '@duckdb/node-api';
import type {
  ConnectionPool,
  QueryResultRow,
  SQL,
  SQLQueryOptions,
} from '../../../core';
import {
  createBoundedConnectionPool,
  JSONSerializer,
  streamUntilAborted,
} from '../../../core';
import {
  duckdbConnection,
  DuckDBDriverType,
  streamRows,
  type DuckDBConnection,
  type DuckDBTransactionOptions,
} from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';

export type DuckDBPoolOptions = {
  fileName: string;
  readonly?: boolean;
  maxConnections?: number;
  instanceOptions?: Record<string, string>;
  serializer?: JSONSerializer;
  transactionOptions?: DuckDBTransactionOptions;
};

export type DuckDBPool = ConnectionPool<DuckDBConnection>;

const toInstanceOptions = (
  options: DuckDBPoolOptions,
): Record<string, string> => ({
  ...options.instanceOptions,
  ...(options.readonly ? { access_mode: 'READ_ONLY' } : {}),
});

const lazyInstance = (options: DuckDBPoolOptions) => {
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

const DuckDBDefaultMaxConnections = 3;

export const duckdbPool = (options: DuckDBPoolOptions): DuckDBPool => {
  const serializer = options.serializer ?? JSONSerializer;
  const instance = lazyInstance(options);

  const pool = createBoundedConnectionPool<DuckDBConnection>({
    driverType: DuckDBDriverType,
    maxConnections: options.maxConnections ?? DuckDBDefaultMaxConnections,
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
    execute: {
      ...pool.execute,
      async *stream<Result extends QueryResultRow = QueryResultRow>(
        sql: SQL,
        options?: SQLQueryOptions,
      ) {
        const connection = await pool.connection(options);
        try {
          yield* streamUntilAborted(
            streamRows<Result>(
              await connection.open(),
              sql,
              serializer,
              options,
            ),
            options,
          );
        } finally {
          await connection.close();
        }
      },
    },
    close: async (closeOptions) => {
      try {
        await pool.close(closeOptions);
      } finally {
        await instance.close();
      }
    },
  };
};
