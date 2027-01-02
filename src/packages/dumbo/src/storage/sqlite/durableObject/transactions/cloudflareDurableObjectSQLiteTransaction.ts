import {
  Abort,
  databaseTransaction,
  executeInTransaction,
  InvalidOperationError,
  rejectSQLTimeouts,
  nestedTransactionNotAllowed,
  sqlExecutor,
  type AbortContext,
  type ConnectionTransactionFactory,
  type DatabaseTransaction,
  type OutermostDatabaseTransaction,
  type DatabaseTransactionOptions,
  type JSONSerializer,
  type TransactionLifecycle,
  type TransactionResult,
} from '../../../../core';
import {
  CloudflareDurableObjectSQLiteDriverType,
  type CloudflareDurableObjectSQLiteClient,
  type CloudflareDurableObjectSQLiteConnection,
} from '../connections';
import { cloudflareDurableObjectSQLiteSQLExecutor } from '../execute';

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
  transaction: Omit<
    OutermostDatabaseTransaction<CloudflareDurableObjectSQLiteConnection>,
    keyof TransactionLifecycle
  >;
  client: Promise<CloudflareDurableObjectSQLiteClient>;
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
  { client, runStorageTransaction }: TransactionContext,
  options: CloudflareDurableObjectSQLiteTransactionOptions,
): TransactionLifecycle => {
  const completion = Promise.withResolvers<void>();
  let execution: Promise<void> | null = null;

  return {
    begin: async () => {
      const started = Promise.withResolvers<void>();
      execution = runStorageTransaction(
        await client,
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
  return databaseTransaction(
    { ...context.transaction, ...deferredStorageTransaction(context, options) },
    options,
  );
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
      await context.client,
      options.allowNestedTransactions ?? false,
      async () => {
        const transaction = databaseTransaction(
          {
            ...context.transaction,
            begin: () => Promise.resolve(),
            commit: () => Promise.resolve(),
            rollback: () => {
              hasRolledBack = true;
              return Promise.resolve();
            },
          },
          options,
        );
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
    serializer: JSONSerializer,
    defaultOptions?: CloudflareDurableObjectSQLiteTransactionOptions,
  ): ConnectionTransactionFactory<CloudflareDurableObjectSQLiteConnection> =>
  (connect, connection) => {
    const runStorageTransaction = storageTransactionRunner();

    const contextFor = (
      options: CloudflareDurableObjectSQLiteTransactionOptions,
    ): TransactionContext => {
      Abort.throwIfAborted(options);
      const client = connect({ abort: Abort.from(options) });
      return {
        transaction: {
          driverType: CloudflareDurableObjectSQLiteDriverType,
          connection: connection(),
          execute: sqlExecutor(
            cloudflareDurableObjectSQLiteSQLExecutor(serializer),
            { connect: () => client },
          ),
        },
        client,
        runStorageTransaction,
      };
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
