import type { DuckDBConnection as DuckDBClient } from '@duckdb/node-api';
import {
  createAmbientConnection,
  createConnection,
  rejectSQLTimeouts,
  transactionFactoryWithDbClient,
} from '../../../core';
import type {
  Connection,
  ConnectionTypes,
  CreateConnectionOptions,
  DatabaseConnectionOptions,
  JSONSerializer,
} from '../../../core';
import { guardExclusiveAccess } from '../../../core/taskProcessing';
import { mapDuckDBError } from '../errors/errorMapper';
import { duckdbSQLExecutor } from '../execute/execute';
import type { DuckDBExplain } from '../execute/explain';
import { setTimeouts, type DuckDBTimeouts } from '../execute/timeouts';
import {
  duckdbTransaction,
  ensureNoOpenTransaction,
  type DuckDBTransaction,
  type DuckDBTransactionOptions,
} from '../transactions/transaction';

export type DuckDBDriverType = 'DuckDB:node-api';
export const DuckDBDriverType: DuckDBDriverType = 'DuckDB:node-api';

export type { DuckDBClient, DuckDBTimeouts };

export type DuckDBConnection = Connection<
  DuckDBConnection,
  ConnectionTypes<
    DuckDBDriverType,
    DuckDBClient,
    DuckDBTransaction,
    DatabaseConnectionOptions<
      DuckDBDriverType,
      DuckDBTimeouts,
      DuckDBTransactionOptions
    >,
    DuckDBExplain,
    never
  >
>;

export type DuckDBConnectionOptions = (
  | {
      connect: () => Promise<DuckDBClient>;
      client?: never;
      timeouts?: DuckDBTimeouts | undefined;
    }
  | { client: DuckDBClient; connect?: never; timeouts?: never }
) & {
  serializer: JSONSerializer;
  transactionOptions?: DuckDBTransactionOptions | undefined;
};

export const duckdbConnection = (
  options: DuckDBConnectionOptions,
): DuckDBConnection => {
  const { serializer, transactionOptions } = options;
  const connectionGuard = guardExclusiveAccess({
    maxQueueSize: Number.MAX_SAFE_INTEGER,
  });

  const connectionOptions: Omit<
    CreateConnectionOptions<DuckDBConnection>,
    'connect' | 'close'
  > = {
    driverType: DuckDBDriverType,
    transactionFactory: (connect, connection) =>
      transactionFactoryWithDbClient<
        DuckDBConnection,
        DuckDBTransactionOptions
      >({
        connect,
        defaultOptions: transactionOptions,
        initTransaction: duckdbTransaction(
          connection,
          serializer,
          connectionGuard,
          options.client ? ensureNoOpenTransaction : () => Promise.resolve(),
        ),
      }),
    executor: ({ serializer }) =>
      duckdbSQLExecutor({ serializer, connectionGuard }),
    serializer,
    connectionOptions: {
      driverType: DuckDBDriverType,
      timeouts: options.timeouts,
      ...(transactionOptions ? { transactionOptions } : {}),
    },
  };

  if (options.client) {
    rejectSQLTimeouts(options.timeouts);
    return createAmbientConnection<DuckDBConnection>({
      ...connectionOptions,
      client: options.client,
    });
  }

  return createConnection<DuckDBConnection>({
    ...connectionOptions,
    connect: async () => {
      try {
        const client = await options.connect();
        try {
          await setTimeouts(client, options.timeouts);
          return client;
        } catch (error) {
          client.closeSync();
          throw error;
        }
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
    close: (client) => {
      client.interrupt();
      client.closeSync();
      return Promise.resolve();
    },
  });
};
