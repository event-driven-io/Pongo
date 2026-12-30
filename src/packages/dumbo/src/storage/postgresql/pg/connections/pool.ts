import pg from 'pg';
import {
  Abort,
  createAmbientConnectionPool,
  createConnectionPool,
  JSONSerializer,
  mergeSQLTimeouts,
  SQL,
  tracer,
  type AbortContext,
  type ConnectionPool,
  type InferTimeoutsFromConnection,
  type JSONSerializationOptions,
  type QueryResultRow,
  type SQLQueryOptions,
} from '../../../../core';
import { defaultPostgreSqlDatabase, parseDatabaseName } from '../../core';
import { setPgTypeParser } from '../serialization';
import {
  restoreTimeouts,
  setTimeouts,
  validatePgTimeouts,
} from '../execute/timeouts';
import {
  pgConnection,
  PgDriverType,
  type PgClientConnection,
  type PgClientConnectionOptions,
  type PgConnection,
  type PgTimeouts,
  type PgPoolClientConnection,
} from './connection';

export type PgNativePool = ConnectionPool<PgPoolClientConnection>;

export type PgAmbientClientPool = ConnectionPool<PgClientConnection>;

export type PgAmbientConnectionPool = ConnectionPool<PgConnection>;

export type PgPool =
  PgNativePool | PgAmbientClientPool | PgAmbientConnectionPool;

const leaveTransaction = async (client: pg.PoolClient): Promise<unknown> => {
  if (!['T', 'E'].includes(client.getTransactionStatus() ?? ''))
    return undefined;
  try {
    await client.query('ROLLBACK');
    return undefined;
  } catch (error) {
    return error;
  }
};

const releasePoolClient = async (
  client: pg.PoolClient,
  closeError?: unknown,
): Promise<void> => {
  const error = closeError ?? (await leaveTransaction(client));
  client.release(
    error instanceof Error ? error : error === undefined ? undefined : true,
  );
};

const streamInOwnTransaction = <ConnectionType extends PgConnection>(
  pool: ConnectionPool<ConnectionType>,
): ConnectionPool<ConnectionType> => ({
  ...pool,
  execute: {
    ...pool.execute,
    async *stream<Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: SQLQueryOptions<InferTimeoutsFromConnection<ConnectionType>>,
    ) {
      Abort.throwIfAborted(options);

      const connection = await pool.connection(options);
      try {
        let hasFailed = false;
        await connection.execute.command(SQL`BEGIN`);
        try {
          await setTimeouts(
            await connection.open(),
            options,
            connection._connectionOptions.serializer,
            'transaction',
          );
          yield* connection.execute.stream<Result>(sql, {
            ...options,
            timeouts: undefined,
            timeoutMS: undefined,
            lockTimeoutMS: undefined,
          });
        } catch (error) {
          hasFailed = true;
          throw error;
        } finally {
          await connection.execute.command(SQL`COMMIT`).catch((error) => {
            if (!hasFailed) throw error;
          });
        }
      } finally {
        await connection.close();
      }
    },
  },
});

type PgPoolConnectionOptions = Omit<
  PgClientConnectionOptions,
  'type' | 'connect' | 'close'
>;

export const pgNativePool = (
  options: PgPoolConnectionOptions & {
    connectionString: string;
    database?: string | undefined;
  },
): PgNativePool => {
  const { connectionString, database, transactionOptions } = options;
  const pool = getPgPool({ connectionString, database });

  const getConnection = (context?: { timeouts?: PgTimeouts | undefined }) =>
    pgConnection({
      type: 'PoolClient',
      connect: async () => {
        const client = await pool.connect();

        setPgTypeParser(client, {
          parseBigInts: true,
          serializer: options.serializer,
        });

        return client;
      },
      close: releasePoolClient,
      serializer: options.serializer,
      timeouts: mergeSQLTimeouts(options.timeouts, context?.timeouts),
      ...(transactionOptions ? { transactionOptions } : {}),
    });

  const open = () => Promise.resolve(getConnection());
  const close = () => endPgPool({ connectionString, database });

  return streamInOwnTransaction(
    createConnectionPool({
      driverType: PgDriverType,
      connection: open,
      close,
      getConnection,
    }),
  );
};

export const pgAmbientNativePool = (
  options: PgPoolConnectionOptions & { pool: pg.Pool },
): PgNativePool => {
  const { pool, transactionOptions } = options;

  return streamInOwnTransaction(
    createConnectionPool({
      driverType: PgDriverType,
      getConnection: (context) =>
        pgConnection({
          type: 'PoolClient',
          connect: () => pool.connect(),
          close: releasePoolClient,
          serializer: options.serializer,
          timeouts: mergeSQLTimeouts(options.timeouts, context.timeouts),
          ...(transactionOptions ? { transactionOptions } : {}),
        }),
    }),
  );
};

const pgScopedConnection = async <ConnectionType extends PgConnection>(
  connection: ConnectionType,
  { abort, timeouts }: AbortContext & { timeouts?: PgTimeouts | undefined },
): Promise<ConnectionType> => {
  const { serializer } = connection._connectionOptions;
  const client = await connection.open({ abort });
  const previous = await setTimeouts(client, { timeouts }, serializer);
  return {
    ...connection,
    _connectionOptions: {
      ...connection._connectionOptions,
      timeouts: mergeSQLTimeouts(
        connection._connectionOptions.timeouts,
        timeouts,
      ),
    },
    close: () => restoreTimeouts(client, previous, serializer),
  };
};

export const pgAmbientConnectionPool = (options: {
  connection: PgConnection;
}): PgAmbientConnectionPool => {
  const { connection } = options;

  return createAmbientConnectionPool({
    driverType: PgDriverType,
    connection,
    getConnection: (context) => pgScopedConnection(connection, context),
  });
};

export const pgClientPool = (
  options: PgPoolConnectionOptions & {
    connectionString: string;
    database?: string | undefined;
  },
): PgAmbientClientPool => {
  const { connectionString, database, transactionOptions } = options;

  return streamInOwnTransaction(
    createConnectionPool({
      driverType: PgDriverType,
      getConnection: (context) => {
        const connect = async () => {
          const client = new pg.Client({ connectionString, database });

          setPgTypeParser(client, {
            parseBigInts: true,
            serializer: options.serializer,
          });

          await client.connect();
          return client;
        };

        return pgConnection({
          type: 'Client',
          connect,
          close: (client) => client.end(),
          serializer: options.serializer,
          timeouts: mergeSQLTimeouts(options.timeouts, context.timeouts),
          ...(transactionOptions ? { transactionOptions } : {}),
        });
      },
    }),
  );
};

export const pgAmbientClientPool = (
  options: PgPoolConnectionOptions & { client: pg.Client },
): PgAmbientClientPool => {
  const { client, transactionOptions } = options;

  const getConnection = (context?: { timeouts?: PgTimeouts | undefined }) => {
    const connect = () => Promise.resolve(client);

    return pgConnection({
      type: 'Client',
      connect,
      close: () => Promise.resolve(),
      serializer: options.serializer,
      timeouts: mergeSQLTimeouts(options.timeouts, context?.timeouts),
      ...(transactionOptions ? { transactionOptions } : {}),
    });
  };

  const open = () => Promise.resolve(getConnection());
  const close = () => Promise.resolve();

  return createConnectionPool({
    driverType: PgDriverType,
    connection: open,
    close,
    getConnection,
  });
};

export const pgAmbientPoolClientPool = (
  options: PgPoolConnectionOptions & { client: pg.PoolClient },
): PgNativePool => {
  const { client, transactionOptions } = options;

  const getConnection = (context?: { timeouts?: PgTimeouts | undefined }) =>
    pgConnection({
      type: 'PoolClient',
      connect: () => Promise.resolve(client),
      close: () => Promise.resolve(),
      serializer: options.serializer,
      timeouts: mergeSQLTimeouts(options.timeouts, context?.timeouts),
      ...(transactionOptions ? { transactionOptions } : {}),
    });

  const open = () => Promise.resolve(getConnection());
  const close = () => Promise.resolve();

  return createConnectionPool({
    driverType: PgDriverType,
    connection: open,
    close,
    getConnection,
  });
};

export type PgPoolPooledOptions =
  | {
      connectionString?: string;
      database?: string;
      pooled: true;
      pool: pg.Pool;
    }
  | {
      connectionString?: string;
      database?: string;
      pool: pg.Pool;
    }
  | {
      connectionString: string;
      database?: string;
      pooled: true;
    }
  | {
      connectionString: string;
      database?: string;
    };

export type PgPoolNotPooledOptions =
  | {
      connectionString?: string;
      database?: string;
      pooled: false;
      client: pg.Client | pg.PoolClient;
    }
  | {
      connectionString?: string;
      database?: string;
      client: pg.Client | pg.PoolClient;
    }
  | {
      connectionString: string;
      database?: string;
      pooled: false;
    }
  | {
      connectionString?: string;
      database?: string;
      connection: PgConnection;
      pooled?: false;
      timeouts?: never;
    };

type PgPoolDefaults = Omit<PgPoolConnectionOptions, 'serializer'>;

export type PgPoolOptions = (PgPoolPooledOptions | PgPoolNotPooledOptions) &
  JSONSerializationOptions &
  PgPoolDefaults;

export function pgPool(
  options: PgPoolPooledOptions & PgPoolDefaults,
): PgNativePool;
export function pgPool(
  options: PgPoolNotPooledOptions & PgPoolDefaults,
): PgAmbientClientPool | PgNativePool;
export function pgPool(
  options: PgPoolOptions,
): PgNativePool | PgAmbientClientPool | PgAmbientConnectionPool;
export function pgPool(
  options: PgPoolOptions,
): PgNativePool | PgAmbientClientPool | PgAmbientConnectionPool {
  const { database, transactionOptions } = options;

  const serializer = options.serialization?.serializer ?? JSONSerializer;

  validatePgTimeouts(options.timeouts);
  const txOpts = {
    ...(transactionOptions ? { transactionOptions } : {}),
    timeouts: options.timeouts,
  };

  if ('client' in options) {
    if ('release' in options.client)
      return pgAmbientPoolClientPool({
        client: options.client,
        serializer,
        ...txOpts,
      });

    return pgAmbientClientPool({
      client: options.client,
      serializer,
      ...txOpts,
    });
  }

  if ('connection' in options)
    return pgAmbientConnectionPool({
      connection: options.connection,
    });

  if ('pooled' in options && options.pooled === false)
    return pgClientPool({
      connectionString: options.connectionString,
      database,
      serializer,
      ...txOpts,
    });

  if ('pool' in options)
    return pgAmbientNativePool({ pool: options.pool, serializer, ...txOpts });

  return pgNativePool({
    connectionString: options.connectionString,
    database,
    serializer,
    ...txOpts,
  });
}

const pools: Map<string, pg.Pool> = new Map();
const usageCounter: Map<string, number> = new Map();

export const getPgPool = (
  connectionStringOrOptions: string | pg.PoolConfig,
): pg.Pool => {
  const connectionString =
    typeof connectionStringOrOptions === 'string'
      ? connectionStringOrOptions
      : connectionStringOrOptions.connectionString!;

  const poolOptions =
    typeof connectionStringOrOptions === 'string'
      ? { connectionString }
      : connectionStringOrOptions;

  const database =
    poolOptions.database ??
    (poolOptions.connectionString
      ? (parseDatabaseName(poolOptions.connectionString) ??
        defaultPostgreSqlDatabase)
      : undefined);

  const lookupKey = key(connectionString, database);

  updatePoolUsageCounter(lookupKey, 1);

  return (
    pools.get(lookupKey) ??
    pools.set(lookupKey, new pg.Pool(poolOptions)).get(lookupKey)!
  );
};

export const endPgPool = async ({
  connectionString,
  database,
  force,
}: {
  connectionString: string;
  database?: string | undefined;
  force?: boolean;
}): Promise<void> => {
  database = database ?? parseDatabaseName(connectionString) ?? undefined;
  const lookupKey = key(connectionString, database);

  const pool = pools.get(lookupKey);
  if (pool && (updatePoolUsageCounter(lookupKey, -1) <= 0 || force === true)) {
    await onEndPool(lookupKey, pool);
  }
};

export const onEndPool = async (lookupKey: string, pool: pg.Pool) => {
  try {
    await pool.end();
  } catch (error) {
    tracer.error('connection-closing-error', { lookupKey, error });
  }
  pools.delete(lookupKey);
};

export const endAllPgPools = () =>
  Promise.all(
    [...pools.entries()].map(([lookupKey, pool]) => onEndPool(lookupKey, pool)),
  );

const key = (connectionString: string, database: string | undefined) =>
  `${connectionString}|${database ?? defaultPostgreSqlDatabase}`;

const updatePoolUsageCounter = (lookupKey: string, by: 1 | -1): number => {
  const currentCounter = usageCounter.get(lookupKey) ?? 0;
  const newCounter = currentCounter + by;

  usageCounter.set(lookupKey, currentCounter + by);

  return newCounter;
};
