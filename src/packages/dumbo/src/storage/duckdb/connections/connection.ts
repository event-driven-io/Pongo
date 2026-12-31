import type { DuckDBConnection as DuckDBClient } from '@duckdb/node-api';
import {
  createAmbientConnection,
  createConnection,
  transactionFactoryWithDbClient,
} from '../../../core';
import type {
  Connection,
  ConnectionTypes,
  CreateConnectionOptions,
  DatabaseConnectionOptions,
  JSONSerializer,
} from '../../../core';
import { mapDuckDBError } from '../errors/errorMapper';
import { duckdbRunningStatements, duckdbSQLExecutor } from '../execute/execute';
import type { DuckDBExplain } from '../execute/explain';
import {
  duckdbTransaction,
  ensureNoOpenTransaction,
  type DuckDBTransaction,
  type DuckDBTransactionOptions,
} from '../transactions/transaction';

export type DuckDBDriverType = 'DuckDB:node-api';
export const DuckDBDriverType: DuckDBDriverType = 'DuckDB:node-api';

export type { DuckDBClient };

export type DuckDBConnection = Connection<
  DuckDBConnection,
  ConnectionTypes<
    DuckDBDriverType,
    DuckDBClient,
    DuckDBTransaction,
    DatabaseConnectionOptions<
      DuckDBDriverType,
      never,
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
  transactionOptions?: DuckDBTransactionOptions | undefined;
};

export const duckdbConnection = (
  options: DuckDBConnectionOptions,
): DuckDBConnection => {
  const statements = duckdbRunningStatements();
  const { serializer, transactionOptions } = options;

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
          statements,
          options.client ? ensureNoOpenTransaction : () => Promise.resolve(),
        ),
      }),
    executor: ({ serializer }) => duckdbSQLExecutor({ serializer, statements }),
    serializer,
    connectionOptions: {
      driverType: DuckDBDriverType,
      ...(transactionOptions ? { transactionOptions } : {}),
    },
  };

  if (options.client)
    return createAmbientConnection<DuckDBConnection>({
      ...connectionOptions,
      client: options.client,
    });

  return createConnection<DuckDBConnection>({
    ...connectionOptions,
    connect: async () => {
      try {
        return await options.connect();
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
    close: async (client) => {
      try {
        await statements.stop(client);
        client.closeSync();
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
  });
};
