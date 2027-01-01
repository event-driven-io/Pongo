import {
  Abort,
  databaseTransaction,
  connectionTransactions,
  executeInTransaction,
  withTransactionFrom,
  InvalidOperationError,
  rejectSQLTimeouts,
  nestedTransactionNotAllowed,
  sqlExecutor,
  type AbortContext,
  type ConnectionTransactionFactory,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type JSONSerializer,
  type ParentTransaction,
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
  connection: () => CloudflareDurableObjectSQLiteConnection;
  getClient: Promise<CloudflareDurableObjectSQLiteClient>;
  options: CloudflareDurableObjectSQLiteTransactionOptions;
  runStorageTransaction: RunStorageTransaction;
  serializer: JSONSerializer;
};

type StorageTransaction = Pick<
  CloudflareDurableObjectSQLiteTransaction,
  'begin' | 'commit' | 'rollback'
>;

type ActiveTransaction = {
  completion: PromiseWithResolvers<void>;
  execution: Promise<void>;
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
  context: TransactionContext,
): StorageTransaction => {
  let active: ActiveTransaction | undefined;

  const begin = async () => {
    const started = Promise.withResolvers<void>();
    const completion = Promise.withResolvers<void>();
    const execution = context.runStorageTransaction(
      await context.getClient,
      context.options.allowNestedTransactions ?? false,
      () => {
        started.resolve();
        return completion.promise;
      },
    );

    await Promise.race([started.promise, execution]);
    active = { completion, execution };
  };

  const commit = async () => {
    active!.completion.resolve();
    await active!.execution;
  };

  const rollback = async (error?: unknown) => {
    const rollbackReason = error ?? transactionRolledBack();
    active!.completion.reject(rollbackReason);

    try {
      await active!.execution;
    } catch (transactionError) {
      if (transactionError === rollbackReason) return;
      throw transactionError;
    }
    throw new InvalidOperationError(
      'Cloudflare Durable Object SQLite transaction did not roll back',
    );
  };

  return { begin, commit, rollback };
};

const createTransaction = (
  context: TransactionContext,
  storageTransaction: StorageTransaction,
  nesting: (
    transaction: ParentTransaction,
  ) => Pick<
    CloudflareDurableObjectSQLiteTransaction,
    'transaction' | 'withTransaction'
  >,
  enlistedIn?: Pick<
    NonNullable<Parameters<typeof databaseTransaction>[1]>,
    'parent' | 'transactions'
  >,
): CloudflareDurableObjectSQLiteTransaction => {
  const { connection, getClient, options, serializer } = context;
  const transaction = databaseTransaction(
    {
      ...storageTransaction,
      execute: sqlExecutor(
        cloudflareDurableObjectSQLiteSQLExecutor(serializer),
        { connect: () => getClient },
      ),
    },
    {
      abort: options.abort,
      allowNestedTransactions: options.allowNestedTransactions,
      ...enlistedIn,
    },
  );

  return {
    connection: connection(),
    driverType: CloudflareDurableObjectSQLiteDriverType,
    begin: transaction.begin,
    commit: transaction.commit,
    rollback: transaction.rollback,
    isCompleted: transaction.isCompleted,
    execute: transaction.execute,
    ...nesting(transaction),
    _transactionOptions: options,
  };
};

const withNestedOptions = (
  context: TransactionContext,
  nested?: CloudflareDurableObjectSQLiteTransactionOptions,
): TransactionContext => {
  rejectSQLTimeouts(nested?.timeouts);
  return { ...context, options: { ...context.options, ...nested } };
};

const createDeferredTransaction = (
  context: TransactionContext,
  parent?: ParentTransaction,
  transactions = connectionTransactions(),
): CloudflareDurableObjectSQLiteTransaction =>
  createTransaction(
    context,
    deferredStorageTransaction(context),
    (current) => {
      const transaction = (
        options?: CloudflareDurableObjectSQLiteTransactionOptions,
      ) =>
        createDeferredTransaction(
          withNestedOptions(context, options),
          current,
          transactions,
        );
      return { transaction, withTransaction: withTransactionFrom(transaction) };
    },
    { parent, transactions },
  );

const runInStorageTransaction = async <Result = never>(
  context: TransactionContext,
  handle: (
    transaction: CloudflareDurableObjectSQLiteTransaction,
    context: AbortContext,
  ) => Promise<TransactionResult<Result> | Result>,
): Promise<Result> => {
  rejectSQLTimeouts(context.options.timeouts);
  const rolledBack = transactionRolledBack();
  let hasRolledBack = false;
  let result: Result;

  try {
    return await context.runStorageTransaction(
      await context.getClient,
      context.options.allowNestedTransactions ?? false,
      async () => {
        const transaction = createTransaction(
          context,
          {
            begin: () => Promise.resolve(),
            commit: () => Promise.resolve(),
            rollback: () => {
              hasRolledBack = true;
              return Promise.resolve();
            },
          },
          (current) => ({
            transaction: (options) =>
              createDeferredTransaction(withNestedOptions(context, options)),
            withTransaction: async (nestedHandle, options) => {
              await current.begin();
              return runInStorageTransaction(
                withNestedOptions(context, options),
                nestedHandle,
              );
            },
          }),
        );
        result = await executeInTransaction(transaction, handle, {
          abort: Abort.from(context.options),
        });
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
      rejectSQLTimeouts(options.timeouts);
      return {
        connection,
        getClient: client,
        options,
        runStorageTransaction,
        serializer,
      };
    };

    return {
      transaction: (options) =>
        createDeferredTransaction(
          contextFor({ ...defaultOptions, ...options }),
        ),
      withTransaction: async (handle, options) =>
        runInStorageTransaction(
          contextFor({ ...defaultOptions, ...options }),
          handle,
        ),
    };
  };
