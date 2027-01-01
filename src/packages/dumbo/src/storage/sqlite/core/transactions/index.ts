import type {
  InferTransactionFromConnection,
  JSONSerializer,
} from '../../../../core';
import {
  DataError,
  databaseTransaction,
  rejectSQLTimeouts,
  withTransactionFrom,
  SQL,
  sqlExecutor,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type DbClientTransactionContext,
  type InferDbClientFromConnection,
} from '../../../../core';
import { sqliteSQLExecutor } from '../../core/execute';
import type {
  AnySQLiteConnection,
  SQLiteClientOrPoolClient,
} from '../connections';

export type SQLiteTransaction<
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  TransactionOptions extends SQLiteTransactionOptions =
    SQLiteTransactionOptions,
> = DatabaseTransaction<ConnectionType, TransactionOptions>;

export type SQLiteTransactionMode = 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE';

const sqliteTransactionModes: readonly string[] = [
  'DEFERRED',
  'IMMEDIATE',
  'EXCLUSIVE',
] satisfies SQLiteTransactionMode[];

export type SQLiteTransactionOptions = DatabaseTransactionOptions & {
  mode?: SQLiteTransactionMode;
  useSavepoints?: boolean;
};

export const sqliteTransaction = <
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
>(
  driverType: ConnectionType['driverType'],
  connection: () => ConnectionType,
  serializer: JSONSerializer,
) => {
  const createTransaction = (
    context: DbClientTransactionContext<
      InferDbClientFromConnection<ConnectionType>,
      SQLiteTransactionOptions
    >,
  ): InferTransactionFromConnection<ConnectionType> => {
    const { getClient, parent, transactions, options } = context;
    const allowNestedTransactions = options.allowNestedTransactions ?? false;
    const useSavepoints = options.useSavepoints ?? false;

    const tx = databaseTransaction(
      {
        execute: sqlExecutor(sqliteSQLExecutor(driverType, serializer), {
          connect: getClient,
        }),
        setNestedTimeouts: () => {
          rejectSQLTimeouts(context.nestedTimeouts);
          return Promise.resolve();
        },
        begin: async () => {
          const client = (await getClient()) as SQLiteClientOrPoolClient;
          rejectSQLTimeouts(options.timeouts);
          const mode = options.mode ?? 'IMMEDIATE';
          if (!sqliteTransactionModes.includes(mode))
            throw new DataError(`Unknown SQLite transaction mode: ${mode}`);
          await client.command(SQL`BEGIN ${SQL.plain(mode)} TRANSACTION`);
        },
        commit: async () => {
          const client = (await getClient()) as SQLiteClientOrPoolClient;
          try {
            await client.command(SQL`COMMIT`);
          } catch (commitError) {
            await client.command(SQL`ROLLBACK`).catch(() => {});
            throw commitError;
          }
        },
        rollback: async () => {
          const client = (await getClient()) as SQLiteClientOrPoolClient;
          await client.command(SQL`ROLLBACK`);
        },
        savepoint: async (level) => {
          const client = (await getClient()) as SQLiteClientOrPoolClient;
          await client.command(
            SQL`SAVEPOINT transaction${SQL.plain(level.toString())}`,
          );
        },
        releaseSavepoint: async (level) => {
          const client = (await getClient()) as SQLiteClientOrPoolClient;
          await client.command(
            SQL`RELEASE transaction${SQL.plain(level.toString())}`,
          );
        },
        rollbackToSavepoint: async (level) => {
          const client = (await getClient()) as SQLiteClientOrPoolClient;
          await client.command(
            SQL`ROLLBACK TO transaction${SQL.plain(level.toString())}`,
          );
        },
      },
      {
        abort: options.abort,
        allowNestedTransactions,
        parent,
        transactions,
        useSavepoints,
      },
    );

    const nested = (nestedOptions?: SQLiteTransactionOptions) =>
      createTransaction({
        getClient,
        options: { ...options, ...nestedOptions },
        nestedTimeouts: nestedOptions?.timeouts,
        parent: tx,
        transactions,
      });

    const transaction: DatabaseTransaction<ConnectionType> = {
      connection: connection(),
      driverType,
      begin: tx.begin,
      commit: tx.commit,
      rollback: tx.rollback,
      isCompleted: tx.isCompleted,
      execute: tx.execute,
      transaction: nested,
      withTransaction: withTransactionFrom(nested),
      _transactionOptions: {
        ...options,
        allowNestedTransactions,
      },
    };

    return transaction;
  };

  return createTransaction;
};
