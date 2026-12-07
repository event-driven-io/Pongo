import pg from 'pg';
import type { JSONSerializer } from '../../../../core';
import {
  createConnection,
  tracer,
  transactionFactoryWithDbClient,
  Abort,
  type Connection,
  type DatabaseTransaction,
  type InferDbClientFromConnection,
  type InferTimeoutsFromConnection,
  type AbortContext,
  type WithConnectionOptions,
  type SQLTimeouts,
} from '../../../../core';
import type { PostgreSQLDriverType } from '../../core';
import { mapPostgresError } from '../../core/errors/errorMapper';
import { pgSQLExecutor } from '../execute';
import { setTimeouts, restoreTimeouts } from '../execute/timeouts';
import { pgTransaction, type PgTransactionOptions } from './transaction';

export type PgDriverType = PostgreSQLDriverType<'pg'>;
export const PgDriverType: PgDriverType = 'PostgreSQL:pg';

export type PgTimeouts = Pick<SQLTimeouts, 'statementMS' | 'lockMS'>;

export type PgPoolClient = pg.PoolClient;
export type PgClient = pg.Client;

export type PgClientOrPoolClient = PgPoolClient | PgClient;

export type PgPoolOrClient = pg.Pool | PgPoolClient | PgClient;

export type PgClientConnection = Connection<
  PgClientConnection,
  PgDriverType,
  PgClient,
  DatabaseTransaction<PgClientConnection, PgTransactionOptions>,
  PgClientConnectionOptions
>;

export type PgPoolClientConnection = Connection<
  PgPoolClientConnection,
  PgDriverType,
  PgPoolClient,
  DatabaseTransaction<PgPoolClientConnection, PgTransactionOptions>,
  PgPoolClientConnectionOptions
>;

export type PgConnection = PgPoolClientConnection | PgClientConnection;

export type PgPoolClientOptions = {
  type: 'PoolClient';
  connect: () => Promise<PgPoolClient>;
  close: (client: PgPoolClient, error?: unknown) => Promise<void>;
};

export type PgClientOptions = {
  type: 'Client';
  connect: () => Promise<PgClient>;
  close: (client: PgClient, error?: unknown) => Promise<void>;
};

export type PgClientConnectionOptions = PgClientOptions & {
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions;
  timeouts?: PgTimeouts | undefined;
};

export type PgPoolClientConnectionOptions = PgPoolClientOptions & {
  serializer: JSONSerializer;
  transactionOptions?: PgTransactionOptions;
  timeouts?: PgTimeouts | undefined;
};

const pgConnectionLifecycle = <Client extends PgClientOrPoolClient>(
  connect: () => Promise<Client>,
  timeouts: PgTimeouts | undefined,
  serializer: JSONSerializer,
  close: (client: Client, error?: unknown) => Promise<void>,
) => {
  let previous: Awaited<ReturnType<typeof setTimeouts>>;
  let timeoutRestoreError: unknown;
  let closing: Promise<void> | undefined;
  const onTimeoutRestoreError = (error: unknown) => {
    timeoutRestoreError = error;
  };
  const closeClient = async (
    client: Client,
    error?: unknown,
  ): Promise<void> => {
    await restoreTimeouts(client, previous, serializer, onTimeoutRestoreError);
    await close(client, error ?? timeoutRestoreError);
  };
  return {
    onTimeoutRestoreError,
    connect: async (): Promise<Client> => {
      const client = await connect().catch((error: unknown) => {
        throw mapPostgresError(error);
      });
      try {
        previous = await setTimeouts(
          client,
          { timeouts },
          serializer,
          'session',
        );
        return client;
      } catch (error) {
        try {
          await close(client, error);
        } catch (closeError) {
          tracer.warn('db:connection:close:error', { error: closeError });
        }
        throw error;
      }
    },
    close: (client: Client, error?: unknown): Promise<void> =>
      (closing ??= closeClient(client, error)),
  };
};

export const pgClientConnection = (
  options: PgClientConnectionOptions,
): PgClientConnection => createPgConnection<PgClientConnection>(options);

export const pgPoolClientConnection = (
  options: PgPoolClientConnectionOptions,
): PgPoolClientConnection =>
  createPgConnection<PgPoolClientConnection>(options);

export type PgConnectionOptions =
  PgPoolClientConnectionOptions | PgClientConnectionOptions;

export function pgConnection(
  options: PgPoolClientConnectionOptions,
): PgPoolClientConnection;
export function pgConnection(
  options: PgClientConnectionOptions,
): PgClientConnection;
export function pgConnection(
  options: PgPoolClientConnectionOptions | PgClientConnectionOptions,
): PgPoolClientConnection | PgClientConnection {
  return options.type === 'Client'
    ? pgClientConnection(options)
    : pgPoolClientConnection(options);
}

const createPgConnection = <ConnectionType extends PgConnection>(options: {
  connect: () => Promise<InferDbClientFromConnection<ConnectionType>>;
  close: (
    client: InferDbClientFromConnection<ConnectionType>,
    error?: unknown,
  ) => Promise<void>;
  serializer: JSONSerializer;
  timeouts?: PgTimeouts | undefined;
  transactionOptions?: PgTransactionOptions;
}): ConnectionType => {
  const lifecycle = pgConnectionLifecycle(
    options.connect,
    options.timeouts,
    options.serializer,
    options.close,
  );
  return createConnection<ConnectionType>({
    driverType: PgDriverType,
    connect: lifecycle.connect,
    close: lifecycle.close,
    transactionFactory: (connect, connection) =>
      transactionFactoryWithDbClient({
        connect,
        defaultOptions: options.transactionOptions,
        initTransaction: pgTransaction(
          connection,
          options.serializer,
          lifecycle.onTimeoutRestoreError,
        ),
      }),
    executor: ({ serializer }) =>
      pgSQLExecutor({
        serializer,
        onTimeoutRestoreError: lifecycle.onTimeoutRestoreError,
      }),
    serializer: options.serializer,
    withConnection:
      (connection) =>
      async <Result>(
        handle: (
          connection: ConnectionType,
          context: AbortContext,
        ) => Promise<Result>,
        scopeOptions?: WithConnectionOptions<
          InferTimeoutsFromConnection<ConnectionType>
        >,
      ): Promise<Result> => {
        Abort.throwIfAborted(scopeOptions);
        const context = { abort: Abort.from(scopeOptions) };
        if (!scopeOptions?.timeouts) return handle(connection(), context);
        const client = await connection().open(context);
        const previous = await setTimeouts(
          client,
          scopeOptions,
          options.serializer,
        );
        try {
          return await handle(connection(), context);
        } finally {
          await restoreTimeouts(
            client,
            previous,
            options.serializer,
            lifecycle.onTimeoutRestoreError,
          );
        }
      },
  });
};

export type ConnectionCheckResult =
  | { successful: true }
  | {
      successful: false;
      code: string | undefined;
      errorType: 'ConnectionRefused' | 'Authentication' | 'Unknown';
      error: unknown;
    };

export const checkConnection = async (
  connectionString: string,
): Promise<ConnectionCheckResult> => {
  const client = new pg.Client({
    connectionString,
  });

  try {
    await client.connect();
    return { successful: true };
  } catch (error) {
    const code =
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : undefined;

    return {
      successful: false,
      errorType:
        code === 'ECONNREFUSED'
          ? 'ConnectionRefused'
          : code === '28P01'
            ? 'Authentication'
            : 'Unknown',
      code,
      error,
    };
  } finally {
    // Ensure the client is closed properly if connected
    await client.end();
  }
};
