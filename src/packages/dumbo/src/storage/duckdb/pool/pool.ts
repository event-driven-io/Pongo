import { DuckDBInstance } from '@duckdb/node-api';
import type { ConnectionPool } from '../../../core';
import {
  createConnectionPool,
  InvalidOperationError,
  JSONSerializer,
} from '../../../core';
import {
  duckdbConnection,
  DuckDBDriverType,
  type DuckDBConnection,
  type DuckDBTransactionOptions,
} from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';

export type DuckDBPoolOptions = {
  fileName: string;
  readonly?: boolean;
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
      return await DuckDBInstance.create(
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

const operationTracker = () => {
  const running = new Set<Promise<unknown>>();
  let closed = false;

  const closedError = () =>
    new InvalidOperationError('DuckDB connection pool has been closed');

  const refuseWhenClosed = () => {
    if (closed) throw closedError();
  };

  const track = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    if (closed) return Promise.reject(closedError());
    const pending = operation();
    const settled = pending.then(
      () => undefined,
      () => undefined,
    );
    running.add(settled);
    void settled.then(() => running.delete(settled));
    return pending;
  };

  return {
    track,
    refuseWhenClosed,
    close: async (): Promise<void> => {
      closed = true;
      while (running.size > 0) await Promise.all(running);
    },
  };
};

export const duckdbPool = (options: DuckDBPoolOptions): DuckDBPool => {
  const serializer = options.serializer ?? JSONSerializer;
  const instance = lazyInstance(options);
  const operations = operationTracker();

  const pool = createConnectionPool<DuckDBConnection>({
    driverType: DuckDBDriverType,
    getConnection: () =>
      duckdbConnection({
        connect: async () => (await instance.get()).connect(),
        serializer,
        transactionOptions: options.transactionOptions,
      }),
  });

  const execute: DuckDBPool['execute'] = {
    explain: (sql, queryOptions) =>
      operations.track(() => pool.execute.explain(sql, queryOptions)),
    query: (sql, queryOptions) =>
      operations.track(() => pool.execute.query(sql, queryOptions)),
    batchQuery: (sqls, queryOptions) =>
      operations.track(() => pool.execute.batchQuery(sqls, queryOptions)),
    command: (sql, commandOptions) =>
      operations.track(() => pool.execute.command(sql, commandOptions)),
    batchCommand: (sqls, commandOptions) =>
      operations.track(() => pool.execute.batchCommand(sqls, commandOptions)),
  };

  let closing: Promise<void> | undefined;

  return {
    ...pool,
    execute,
    connection: (connectionOptions) =>
      operations.track(() => pool.connection(connectionOptions)),
    withConnection: (handle, connectionOptions) =>
      operations.track(() => pool.withConnection(handle, connectionOptions)),
    transaction: (transactionOptions) => {
      operations.refuseWhenClosed();
      return pool.transaction(transactionOptions);
    },
    withTransaction: (handle, transactionOptions) =>
      operations.track(() => pool.withTransaction(handle, transactionOptions)),
    close: () =>
      (closing ??= (async () => {
        await operations.close();
        await instance.close();
      })()),
  };
};
