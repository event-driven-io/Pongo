import type { D1Database } from '@cloudflare/workers-types';
import {
  transactionFactoryWithDbClient,
  rejectSQLTimeouts,
  type Connection,
  type DatabaseConnectionOptions,
  type JSONSerializer,
} from '../../../../core';
import {
  sqliteAmbientClientConnection,
  type SQLiteClientOptions,
  type SQLiteConnectionTypes,
  type SQLiteDriverType,
} from '../../core';
import { mapD1Error } from '../errors/errorMapper';
import {
  d1Transaction,
  type D1Transaction,
  type D1TransactionOptions,
} from '../transactions';
import {
  d1Client,
  type D1Client,
  type D1ClientOptions,
  type D1SessionOptions,
} from './d1Client';

export type D1DriverType = SQLiteDriverType<'d1'>;
export const D1DriverType: D1DriverType = 'SQLite:d1';

export type D1Connection = Connection<
  D1Connection,
  SQLiteConnectionTypes<
    D1DriverType,
    D1Client,
    D1Transaction,
    D1ConnectionOptions
  >
> & {
  d1Session: (constraintOrBookmark?: D1SessionOptions) => Promise<D1Connection>;
  withD1Session: <Result = never>(
    handle: (connection: D1Connection) => Promise<Result>,
    options?: D1SessionOptions,
  ) => Promise<Result>;
};

type D1ConnectionConfiguration = SQLiteClientOptions &
  DatabaseConnectionOptions<D1DriverType, never, D1TransactionOptions>;

export type D1ConnectionOptions =
  | (D1ConnectionConfiguration & {
      connection: D1Connection;
      client?: never;
      database?: D1Database;
      serializer: JSONSerializer;
      transaction?: D1Transaction;
    })
  | (D1ConnectionConfiguration &
      D1ClientOptions & {
        client?: D1Client;
        connection?: never;
        transaction?: D1Transaction;
      });

export const d1Connection = (options: D1ConnectionOptions) => {
  rejectSQLTimeouts(options.timeouts);
  const connection = options.connection ??
    options.transaction?.connection ?? {
      ...sqliteAmbientClientConnection<D1Connection>({
        driverType: D1DriverType,
        client:
          'client' in options && options.client
            ? options.client
            : d1Client(options),
        transactionFactory: (connect, connection) => {
          const initTransaction = d1Transaction(connection);
          const ownSession = () =>
            transactionFactoryWithDbClient({
              connect,
              defaultOptions: options.transactionOptions,
              initTransaction,
            });
          return {
            transaction: (transactionOptions) =>
              ownSession().transaction(transactionOptions),
            withTransaction: (handle, transactionOptions) =>
              ownSession().withTransaction(handle, transactionOptions),
          };
        },
        serializer: options.serializer,
        errorMapper: mapD1Error,
      }),
    };

  connection.d1Session = async (
    constraintOrBookmark?: D1SessionOptions,
  ): Promise<D1Connection> => {
    const client = await connection.open();

    const sessionClient = await client.withSession(constraintOrBookmark);

    if ('connection' in options) {
      const { connection: _connection, ...clientOptions } = options;
      return d1Connection({
        ...clientOptions,
        database: sessionClient.database,
        client: sessionClient,
      });
    }

    return d1Connection({ ...options, client: sessionClient });
  };

  connection.withD1Session = async <Result = never>(
    handle: (connection: D1Connection) => Promise<Result>,
    options?: D1SessionOptions,
  ): Promise<Result> => {
    const sessionConnection = await connection.d1Session(options);

    try {
      return await handle(sessionConnection);
    } finally {
      await sessionConnection.close();
    }
  };

  return connection;
};
