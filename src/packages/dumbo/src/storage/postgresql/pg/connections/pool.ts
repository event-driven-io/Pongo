import pg from 'pg';
import {
  createAmbientConnectionPool,
  createConnectionPool,
  JSONSerializer,
  tracer,
  type ConnectionPool,
  type JSONSerializationOptions,
} from '../../../../core';
import { defaultPostgreSqlDatabase, parseDatabaseName } from '../../core';
import { setPgTypeParser } from '../serialization';
import { validatePgTimeouts } from '../execute/timeouts';
import {
  pgConnection,
  PgDriverType,
  type PgClientConnection,
  type PgConnection,
  type PgTimeouts,
  type PgPoolClientConnection,
} from './connection';
import type { PgTransactionOptions } from './transaction';

export type PgNativePool = ConnectionPool<PgPoolClientConnection>;

export type PgAmbientClientPool = ConnectionPool<PgClientConnection>;

export type PgAmbientConnectionPool = ConnectionPool<PgConnection>;

export type PgPool =
  PgNativePool | PgAmbientClientPool | PgAmbientConnectionPool;

export const pgNativePool = (options: {
  connectionString: string;
  database?: string | undefined;
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions | undefined;
  timeouts?: PgTimeouts | undefined;
}): PgNativePool => {
  const { connectionString, database, transactionOptions } = options;
  validatePgTimeouts(options.timeouts);
  const pool = getPgPool({
    connectionString,
    database,
  });

  const getConnection = () =>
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
      close: (client, error) =>
        Promise.resolve(
          client.release(
            error instanceof Error
              ? error
              : error === undefined
                ? undefined
                : true,
          ),
        ),
      serializer: options.serializer,
      timeouts: options.timeouts,
      ...(transactionOptions ? { transactionOptions } : {}),
    });

  const open = () => Promise.resolve(getConnection());
  const close = () => endPgPool({ connectionString, database });

  return createConnectionPool({
    driverType: PgDriverType,
    connection: open,
    close,
    getConnection,
  });
};

export const pgAmbientNativePool = (options: {
  pool: pg.Pool;
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions | undefined;
  timeouts?: PgTimeouts | undefined;
}): PgNativePool => {
  const { pool, transactionOptions } = options;

  return createConnectionPool({
    driverType: PgDriverType,
    getConnection: () =>
      pgConnection({
        type: 'PoolClient',
        connect: () => pool.connect(),
        close: (client, error) =>
          Promise.resolve(
            client.release(
              error instanceof Error
                ? error
                : error === undefined
                  ? undefined
                  : true,
            ),
          ),
        serializer: options.serializer,
        timeouts: options.timeouts,
        ...(transactionOptions ? { transactionOptions } : {}),
      }),
  });
};

export const pgAmbientConnectionPool = (options: {
  connection: PgConnection;
}): PgAmbientConnectionPool => {
  const { connection } = options;

  return createAmbientConnectionPool({
    driverType: PgDriverType,
    connection,
  });
};

export const pgClientPool = (options: {
  connectionString: string;
  database?: string | undefined;
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions | undefined;
  timeouts?: PgTimeouts | undefined;
}): PgAmbientClientPool => {
  const { connectionString, database, transactionOptions } = options;

  return createConnectionPool({
    driverType: PgDriverType,
    getConnection: () => {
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
        timeouts: options.timeouts,
        ...(transactionOptions ? { transactionOptions } : {}),
      });
    },
  });
};

export const pgAmbientClientPool = (options: {
  client: pg.Client;
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions | undefined;
  timeouts?: PgTimeouts | undefined;
}): PgAmbientClientPool => {
  const { client, transactionOptions } = options;

  const getConnection = () => {
    const connect = () => Promise.resolve(client);

    return pgConnection({
      type: 'Client',
      connect,
      close: () => Promise.resolve(),
      serializer: options.serializer,
      timeouts: options.timeouts,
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

export const pgAmbientPoolClientPool = (options: {
  client: pg.PoolClient;
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions | undefined;
  timeouts?: PgTimeouts | undefined;
}): PgNativePool => {
  const { client, transactionOptions } = options;

  const getConnection = () =>
    pgConnection({
      type: 'PoolClient',
      connect: () => Promise.resolve(client),
      close: () => Promise.resolve(),
      serializer: options.serializer,
      timeouts: options.timeouts,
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

export type PgPoolOptions = (PgPoolPooledOptions | PgPoolNotPooledOptions) &
  JSONSerializationOptions & {
    transactionOptions?: PgTransactionOptions;
    timeouts?: PgTimeouts | undefined;
  };

export function pgPool(
  options: PgPoolPooledOptions & {
    transactionOptions?: PgTransactionOptions;
    timeouts?: PgTimeouts | undefined;
  },
): PgNativePool;
export function pgPool(
  options: PgPoolNotPooledOptions & {
    transactionOptions?: PgTransactionOptions;
    timeouts?: PgTimeouts | undefined;
  },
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
