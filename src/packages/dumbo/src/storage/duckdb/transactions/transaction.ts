import {
  databaseTransaction,
  executeInNestedTransaction,
  InvalidOperationError,
  rejectSQLTimeouts,
  sqlExecutor,
} from '../../../core';
import type {
  DatabaseTransaction,
  DatabaseTransactionOptions,
  DbClientTransactionContext,
  JSONSerializer,
} from '../../../core';
import {
  DuckDBDriverType,
  type DuckDBClient,
  type DuckDBConnection,
} from '../connections/connection';
import {
  isAbortedTransactionError,
  mapDuckDBError,
} from '../errors/errorMapper';
import {
  duckdbSQLExecutor,
  type DuckDBRunningStatements,
} from '../execute/execute';

export type DuckDBTransactionOptions = DatabaseTransactionOptions;

export type DuckDBTransaction = DatabaseTransaction<
  DuckDBConnection,
  DuckDBTransactionOptions
>;

const runTransactionStatement = async (
  client: Promise<DuckDBClient>,
  statement: string,
): Promise<void> => {
  try {
    await (await client).run(statement);
  } catch (error) {
    throw mapDuckDBError(error);
  }
};

const ensureNotAborted = async (
  client: Promise<DuckDBClient>,
): Promise<void> => {
  try {
    await (await client).run('SELECT 1');
  } catch (error) {
    if (!isAbortedTransactionError(error)) throw mapDuckDBError(error);
    throw new InvalidOperationError(
      'Transaction was rolled back because a statement in it failed. Let the error leave the transaction',
    );
  }
};

const transactionId = async (
  client: Promise<DuckDBClient>,
): Promise<unknown> => {
  const reader = await (
    await client
  ).runAndReadAll('SELECT txid_current() AS id');
  return reader.getRowObjects()[0]?.id;
};

export const ensureNoOpenTransaction = async (
  client: Promise<DuckDBClient>,
): Promise<void> => {
  try {
    if ((await transactionId(client)) !== (await transactionId(client))) return;
  } catch (error) {
    if (!isAbortedTransactionError(error)) throw mapDuckDBError(error);
  }
  throw new InvalidOperationError(
    'Cannot start a transaction: the supplied DuckDB client already has one open. Commit it or roll it back first',
  );
};

export const duckdbTransaction =
  (
    connection: () => DuckDBConnection,
    serializer: JSONSerializer,
    statements: DuckDBRunningStatements,
    beforeBegin: (client: Promise<DuckDBClient>) => Promise<void>,
  ) =>
  (
    context: DbClientTransactionContext<DuckDBClient, DuckDBTransactionOptions>,
  ): DuckDBTransaction => {
    const { options, client } = context;
    const allowNestedTransactions = options.allowNestedTransactions ?? false;

    const commitOrRollBack = async () => {
      try {
        await ensureNotAborted(client);
        await runTransactionStatement(client, 'COMMIT');
      } catch (commitError) {
        await runTransactionStatement(client, 'ROLLBACK').catch(() => {});
        throw commitError;
      }
    };

    const lifecycle = databaseTransaction(
      {
        begin: async () => {
          rejectSQLTimeouts(options.timeouts);
          await beforeBegin(client);
          await runTransactionStatement(
            client,
            options.readonly
              ? 'BEGIN TRANSACTION READ ONLY'
              : 'BEGIN TRANSACTION',
          );
        },
        commit: commitOrRollBack,
        rollback: () => runTransactionStatement(client, 'ROLLBACK'),
      },
      {
        abort: options.abort,
        allowNestedTransactions,
        onTransactionFinished: context.onTransactionFinished,
      },
    );

    const transaction: DuckDBTransaction = {
      connection: connection(),
      driverType: DuckDBDriverType,
      begin: lifecycle.begin,
      commit: lifecycle.commit,
      rollback: lifecycle.rollback,
      execute: sqlExecutor(duckdbSQLExecutor({ serializer, statements }), {
        connect: () => client,
      }),
      withTransaction: async (handle, nestedOptions) => {
        rejectSQLTimeouts(nestedOptions?.timeouts);
        return executeInNestedTransaction(transaction, handle, nestedOptions);
      },
      _transactionOptions: { ...options, allowNestedTransactions },
    };

    return transaction;
  };
