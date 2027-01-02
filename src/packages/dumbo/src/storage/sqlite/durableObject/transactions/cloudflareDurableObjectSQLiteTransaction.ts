import {
  Abort,
  transactionFactoryWithDbClient,
  executeInTransaction,
  InvalidOperationError,
  rejectSQLTimeouts,
  nestedTransactionNotAllowed,
  type AbortContext,
  type ConnectionTransactionFactory,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type TransactionLifecycle,
  type TransactionResult,
} from '../../../../core';
import type {
  CloudflareDurableObjectSQLiteClient,
  CloudflareDurableObjectSQLiteConnection,
} from '../connections';

export type CloudflareDurableObjectSQLiteTransactionOptions = Omit<
  DatabaseTransactionOptions,
  'readonly'
>;

export type CloudflareDurableObjectSQLiteTransaction = DatabaseTransaction<
  CloudflareDurableObjectSQLiteConnection,
  CloudflareDurableObjectSQLiteTransactionOptions
>;

type RunStorageTransaction = <Result>(
  client: CloudflareDurableObjectSQLiteClient,
  allowNestedTransactions: boolean,
  handle: () => Promise<Result>,
) => Promise<Result>;

type TransactionContext = {
  connection: CloudflareDurableObjectSQLiteConnection;
  runStorageTransaction: RunStorageTransaction;
};

const transactionRolledBack = () =>
  new InvalidOperationError(
    'Cloudflare Durable Object SQLite transaction rolled back',
  );

const storageTransactionRunner = (): RunStorageTransaction => {
  let transactionDepth = 0;

  return (client, allowNestedTransactions, handle) =>
    client.storage.transaction(async () => {
      if (transactionDepth > 0 && !allowNestedTransactions) {
        throw nestedTransactionNotAllowed();
      }

      transactionDepth++;
      try {
        return await handle();
      } finally {
        transactionDepth--;
      }
    });
};

const deferredStorageTransaction = (
  { connection, runStorageTransaction }: TransactionContext,
  options: CloudflareDurableObjectSQLiteTransactionOptions,
): TransactionLifecycle => {
  const completion = Promise.withResolvers<void>();
  let execution: Promise<void> | null = null;

  return {
    begin: async () => {
      const started = Promise.withResolvers<void>();
      execution = runStorageTransaction(
        await connection.open(),
        options.allowNestedTransactions ?? false,
        () => {
          started.resolve();
          return completion.promise;
        },
      );

      await Promise.race([started.promise, execution]);
    },
    commit: async () => {
      completion.resolve();
      await execution;
    },
    rollback: async (error) => {
      const rollbackReason = error ?? transactionRolledBack();
      completion.reject(rollbackReason);

      try {
        await execution;
      } catch (transactionError) {
        if (transactionError === rollbackReason) return;
        throw transactionError;
      }
      throw new InvalidOperationError(
        'Cloudflare Durable Object SQLite transaction did not roll back',
      );
    },
  };
};

const deferredTransaction = (
  context: TransactionContext,
  options: CloudflareDurableObjectSQLiteTransactionOptions,
): CloudflareDurableObjectSQLiteTransaction => {
  rejectSQLTimeouts(options.timeouts);
  return transactionFactoryWithDbClient({
    connection: () => context.connection,
    initTransaction: () => ({
      execute: context.connection.execute,
      ...deferredStorageTransaction(context, options),
    }),
  }).transaction(options);
};

const executeInStorageTransaction = async <Result = never>(
  context: TransactionContext,
  options: CloudflareDurableObjectSQLiteTransactionOptions,
  handle: (
    transaction: CloudflareDurableObjectSQLiteTransaction,
    context: AbortContext,
  ) => Promise<TransactionResult<Result> | Result>,
): Promise<Result> => {
  rejectSQLTimeouts(options.timeouts);
  const rolledBack = transactionRolledBack();
  let hasRolledBack = false;
  let result: Result;

  try {
    return await context.runStorageTransaction(
      await context.connection.open(),
      options.allowNestedTransactions ?? false,
      async () => {
        const transaction = transactionFactoryWithDbClient({
          connection: () => context.connection,
          initTransaction: () => ({
            execute: context.connection.execute,
            begin: () => Promise.resolve(),
            commit: () => Promise.resolve(),
            rollback: () => {
              hasRolledBack = true;
              return Promise.resolve();
            },
          }),
        }).transaction(options);
        result = await executeInTransaction(
          {
            ...transaction,
            transaction: (nestedOptions) =>
              deferredTransaction(context, { ...options, ...nestedOptions }),
            withTransaction: async (nestedHandle, nestedOptions) => {
              await transaction.begin();
              return executeInStorageTransaction(
                context,
                { ...options, ...nestedOptions },
                nestedHandle,
              );
            },
          },
          handle,
          { abort: Abort.from(options) },
        );
        if (hasRolledBack) throw rolledBack;
        return result;
      },
    );
  } catch (error) {
    if (error === rolledBack) return result!;
    throw error;
  }
};

export const cloudflareDurableObjectSQLiteTransactionFactory =
  (
    defaultOptions?: CloudflareDurableObjectSQLiteTransactionOptions,
  ): ConnectionTransactionFactory<CloudflareDurableObjectSQLiteConnection> =>
  (connection) => {
    const runStorageTransaction = storageTransactionRunner();

    const contextFor = (
      options: CloudflareDurableObjectSQLiteTransactionOptions,
    ): TransactionContext => {
      Abort.throwIfAborted(options);
      return { connection: connection(), runStorageTransaction };
    };

    return {
      transaction: (perCallOptions) => {
        const options = { ...defaultOptions, ...perCallOptions };
        return deferredTransaction(contextFor(options), options);
      },
      withTransaction: async (handle, perCallOptions) => {
        const options = { ...defaultOptions, ...perCallOptions };
        return executeInStorageTransaction(
          contextFor(options),
          options,
          handle,
        );
      },
    };
  };
