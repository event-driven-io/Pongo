import {
  InvalidOperationError,
  nestedTransactionNotAllowed,
  rejectSQLTimeouts,
  sqlExecutor,
  type DatabaseTransaction,
  type OutermostDatabaseTransaction,
  type DatabaseTransactionOptions,
  type DbClientTransactionContext,
} from '../../../../core';
import {
  D1DriverType,
  type D1Client,
  type D1Connection,
  type D1SessionOptions,
} from '../connections';
import { d1SQLExecutor } from '../execute';

export type D1Transaction = DatabaseTransaction<
  D1Connection,
  D1TransactionOptions
>;

export type D1TransactionOptions = DatabaseTransactionOptions & {
  d1Session?: D1SessionOptions;
  mode?: D1TransactionMode;
};

export type D1TransactionMode = 'session_based' | 'strict';

export class D1TransactionNotSupportedError extends Error {
  constructor() {
    super(
      'D1 does not support SQL transactions (BEGIN/COMMIT/ROLLBACK/SAVEPOINT). ' +
        'Use { mode: "session_based" } to opt-in to session+batch semantics, or use ' +
        'connection.execute.batchCommand() for atomic multi-statement execution.',
    );
    this.name = 'D1TransactionNotSupportedError';
  }
}

export const d1Transaction = (connection: () => D1Connection) => {
  let openTransactions = 0;

  return ({
    getClient,
    options,
  }: DbClientTransactionContext<
    D1Client,
    D1TransactionOptions
  >): OutermostDatabaseTransaction<D1Connection> => {
    rejectSQLTimeouts(options.timeouts);
    let sessionClient: D1Client | null = null;

    const endSession = () => {
      sessionClient = null;
      openTransactions--;
      return Promise.resolve();
    };

    return {
      driverType: D1DriverType,
      connection: connection(),
      execute: sqlExecutor(d1SQLExecutor(), {
        connect: () => {
          if (!sessionClient) {
            throw new InvalidOperationError(
              'Transaction has not been started. Call begin() first.',
            );
          }
          return Promise.resolve(sessionClient);
        },
      }),
      begin: async () => {
        if (options.mode !== 'session_based') {
          throw new D1TransactionNotSupportedError();
        }

        if (openTransactions > 0 && !options.allowNestedTransactions)
          throw nestedTransactionNotAllowed();

        openTransactions++;
        try {
          const client = await getClient();
          sessionClient = await client.withSession(options.d1Session);
        } catch (error) {
          openTransactions--;
          throw error;
        }
      },
      commit: endSession,
      rollback: endSession,
    };
  };
};
