import type { DatabaseTransaction } from '@event-driven-io/dumbo';
import { pongoTransactionCache } from './cache';
import { PongoError } from './errors';
import type {
  PongoDb,
  PongoDbTransaction,
  PongoTransactionOptions,
} from './typing';

export type PongoNestedTransactionOptions = {
  allowNestedTransactions?: boolean;
};

export type PongoConnectionOptionsWithTransactions<
  ConnectionOptions extends object = object,
  TransactionOptions extends PongoNestedTransactionOptions =
    PongoNestedTransactionOptions,
> = Omit<ConnectionOptions, 'transactionOptions'> & {
  transactionOptions: TransactionOptions;
};

export const withPongoTransactionOptions = <
  ConnectionOptions extends object = object,
  TransactionOptions extends PongoNestedTransactionOptions =
    PongoNestedTransactionOptions,
>(
  connectionOptions?: ConnectionOptions & {
    transactionOptions?: TransactionOptions | undefined;
  },
): PongoConnectionOptionsWithTransactions<
  ConnectionOptions,
  TransactionOptions
> => {
  const currentTransactionOptions = connectionOptions?.transactionOptions;

  return {
    ...(connectionOptions ?? ({} as ConnectionOptions)),
    transactionOptions: {
      ...(currentTransactionOptions ?? ({} as TransactionOptions)),
      allowNestedTransactions:
        currentTransactionOptions?.allowNestedTransactions ?? true,
    },
  };
};

export const pongoTransaction = (
  options: PongoTransactionOptions,
): PongoDbTransaction => {
  let isCommitted = false;
  let isRolledBack = false;
  let databaseName: string | null = null;
  let transaction: DatabaseTransaction | null = null;
  const cache = pongoTransactionCache();

  return {
    cache,
    enlistDatabase: async (db: PongoDb): Promise<DatabaseTransaction> => {
      if (transaction && databaseName !== db.databaseName)
        throw new PongoError(
          "There's already other database assigned to transaction",
        );

      if (transaction && databaseName === db.databaseName) return transaction;

      databaseName = db.databaseName;
      transaction = db.transaction({
        statementTimeoutMS: options.timeoutMS,
      });
      await transaction.begin();

      return transaction;
    },
    commit: async () => {
      if (isCommitted) return;
      if (isRolledBack) throw new PongoError('Transaction is not active!');

      isCommitted = true;

      if (transaction) {
        await transaction.commit();
        transaction = null;
      }
      await cache.commit();
    },
    rollback: async (error?: unknown) => {
      if (isCommitted)
        throw new PongoError('Cannot rollback commited transaction!');
      if (isRolledBack) return;

      isRolledBack = true;

      if (transaction) {
        await transaction.rollback(error);
        transaction = null;
      }
      cache.clear();
    },
    get databaseName() {
      return databaseName;
    },
    isStarting: false,
    isCommitted,
    get isActive() {
      return !isCommitted && !isRolledBack;
    },
    get sqlExecutor() {
      if (transaction === null)
        throw new PongoError('No database transaction was started');

      return transaction.execute;
    },
    options,
  };
};
