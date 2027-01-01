import type { DuckDBConnection as DuckDBClient } from '@duckdb/node-api';
import {
  createConnection,
  transactionFactoryWithDbClient,
} from '../../../core';
import type {
  Connection,
  ConnectionTypes,
  DatabaseConnectionOptions,
  JSONSerializer,
} from '../../../core';
import { mapDuckDBError } from '../errors/errorMapper';
import { duckdbRunningStatements, duckdbSQLExecutor } from '../execute/execute';
import type { DuckDBExplain } from '../execute/explain';
import {
  restoreTimeouts,
  setTimeouts,
  type DuckDBTimeouts,
} from '../execute/timeouts';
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
    DuckDBExplain
  >
>;

export type DuckDBConnectionOptions = (
  | { connect: () => Promise<DuckDBClient>; client?: never }
  | { client: DuckDBClient; connect?: never }
) & {
  serializer: JSONSerializer;
  timeouts?: DuckDBTimeouts | undefined;
  transactionOptions?: DuckDBTransactionOptions | undefined;
};

export const duckdbConnection = (
  options: DuckDBConnectionOptions,
): DuckDBConnection => {
  const statements = duckdbRunningStatements();
  const { client: providedClient, serializer } = options;
  const { timeouts, transactionOptions } = options;
  let previousTimeout: Awaited<ReturnType<typeof setTimeouts>>;

  return createConnection<DuckDBConnection>({
    driverType: DuckDBDriverType,
    connect: async () => {
      try {
        const client = providedClient ?? (await options.connect());
        try {
          previousTimeout = await setTimeouts(client, timeouts);
          return client;
        } catch (error) {
          if (!providedClient) client.closeSync();
          throw error;
        }
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
    close: async (client) => {
      if (providedClient) return restoreTimeouts(client, previousTimeout);
      try {
        await statements.stop(client);
        client.closeSync();
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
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
          statements,
          providedClient ? ensureNoOpenTransaction : () => Promise.resolve(),
        ),
      }),
    executor: ({ serializer }) => duckdbSQLExecutor({ serializer, statements }),
    serializer,
    connectionOptions: {
      driverType: DuckDBDriverType,
      timeouts,
      ...(transactionOptions ? { transactionOptions } : {}),
    },
  });
};
