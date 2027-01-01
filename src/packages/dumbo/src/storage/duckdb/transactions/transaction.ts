import {
  databaseTransaction,
  executeInNestedTransaction,
  InvalidOperationError,
  rejectSQLTimeouts,
  sqlExecutor,
} from '../../../core';
import type {
  AbortContext,
  DatabaseTransaction,
  DatabaseTransactionOptions,
  DbClientTransactionContext,
  JSONSerializer,
  TransactionResult,
} from '../../../core';
import type { ExclusiveAccessGuard } from '../../../core/taskProcessing';
import {
  DuckDBDriverType,
  type DuckDBClient,
  type DuckDBConnection,
} from '../connections/connection';
import {
  isAbortedTransactionError,
  mapDuckDBError,
} from '../errors/errorMapper';
import { duckdbSQLExecutor } from '../execute/execute';
import {
  restoreTimeouts,
  setTimeouts,
  type DuckDBTimeouts,
} from '../execute/timeouts';

export type DuckDBTransactionOptions =
  DatabaseTransactionOptions<DuckDBTimeouts>;

export interface DuckDBTransaction extends DatabaseTransaction<
  DuckDBConnection,
  DuckDBTransactionOptions
> {
  withTransaction<Result = never>(
    this: void,
    handle: (
      transaction: DuckDBTransaction,
      context: AbortContext,
    ) => Promise<TransactionResult<Result> | Result>,
    options?: DatabaseTransactionOptions,
  ): Promise<Result>;
}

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
    connectionGuard: ExclusiveAccessGuard,
    beforeBegin: (client: Promise<DuckDBClient>) => Promise<void>,
  ) =>
  (
    context: DbClientTransactionContext<DuckDBClient, DuckDBTransactionOptions>,
  ): DuckDBTransaction => {
    const { options, client } = context;
    const allowNestedTransactions = options.allowNestedTransactions ?? false;

    let previousTimeout: Awaited<ReturnType<typeof setTimeouts>>;

    const restoringTimeouts = async (
      run: () => Promise<void>,
    ): Promise<void> => {
      try {
        await run();
      } finally {
        await restoreTimeouts(await client, previousTimeout);
      }
    };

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
        begin: () =>
          connectionGuard.execute(async () => {
            await beforeBegin(client);
            previousTimeout = await setTimeouts(await client, options.timeouts);
            try {
              await runTransactionStatement(
                client,
                options.readonly
                  ? 'BEGIN TRANSACTION READ ONLY'
                  : 'BEGIN TRANSACTION',
              );
            } catch (error) {
              await restoreTimeouts(await client, previousTimeout);
              throw error;
            }
          }),
        commit: () =>
          connectionGuard.execute(() => restoringTimeouts(commitOrRollBack)),
        rollback: () =>
          connectionGuard.execute(() =>
            restoringTimeouts(() =>
              runTransactionStatement(client, 'ROLLBACK'),
            ),
          ),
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
      execute: sqlExecutor(duckdbSQLExecutor({ serializer, connectionGuard }), {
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
