import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
  rejectSQLTimeouts,
  sqlExecutorInConnection,
  type SQLExecutorCapabilities,
  type SQLExplain,
  type SQLTimeouts,
  type WithSQLExecutor,
} from '../execute';
import { Abort, type AbortContext, type AbortOptions } from '../taskProcessing';
import { tracer } from '../tracing';
import type {
  AnyConnection,
  InferExecutorCapabilitiesFromConnection,
  InferTimeoutsFromConnection,
  InferTransactionFromConnection,
  InferTransactionOptionsFromConnection,
} from './connection';

export interface DatabaseTransaction<
  ConnectionType extends AnyConnection = AnyConnection,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts> =
    DatabaseTransactionOptions<InferTimeoutsFromConnection<ConnectionType>>,
> extends WithSQLExecutor<
  InferExecutorCapabilitiesFromConnection<ConnectionType>
> {
  driverType: ConnectionType['driverType'];
  connection: ConnectionType;
  begin: () => Promise<void>;
  commit: () => Promise<void>;
  rollback: (error?: unknown) => Promise<void>;
  transaction: (
    options?: TransactionOptionsType,
  ) => DatabaseTransaction<ConnectionType, TransactionOptionsType>;
  withTransaction<Result = never>(
    this: void,
    handle: (
      transaction: DatabaseTransaction<ConnectionType, TransactionOptionsType>,
      context: AbortContext,
    ) => Promise<TransactionResult<Result> | Result>,
    options?: TransactionOptionsType,
  ): Promise<Result>;
  _transactionOptions: TransactionOptionsType;
}

export interface AnyDatabaseTransaction<
  Explain extends SQLExplain = SQLExplain,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
> extends DatabaseTransaction<any, any> {
  execute: WithSQLExecutor<
    SQLExecutorCapabilities<SQLTimeouts, Explain>
  >['execute'];
  transaction: (
    options?: AnyDatabaseTransaction['_transactionOptions'],
  ) => AnyDatabaseTransaction<Explain>;
  withTransaction<Result = never>(
    this: void,
    handle: (
      transaction: AnyDatabaseTransaction<Explain>,
      context: AbortContext,
    ) => Promise<TransactionResult<Result> | Result>,
    options?: AnyDatabaseTransaction['_transactionOptions'],
  ): Promise<Result>;
}

export type DatabaseTransactionOptions<Timeouts extends SQLTimeouts = never> =
  AbortOptions & {
    timeouts?: Timeouts | undefined;
    allowNestedTransactions?: boolean;
    readonly?: boolean;
    statementTimeoutMS?: number | undefined;
  };

export type TransactionLifecycle<
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts> =
    DatabaseTransactionOptions,
> = {
  begin: () => Promise<void>;
  commit: () => Promise<void>;
  rollback: (error?: unknown) => Promise<void>;
} & ('useSavepoints' extends keyof TransactionOptionsType
  ? { savepoint: (level: number) => TransactionLifecycle }
  : { savepoint?: never }) &
  ([NonNullable<TransactionOptionsType['timeouts']>] extends [never]
    ? { setTimeouts?: never }
    : {
        setTimeouts: (
          timeouts: NonNullable<TransactionOptionsType['timeouts']>,
        ) => Promise<() => Promise<void>>;
      });

const transactionAlreadyCompleted = (
  message = 'Transaction has already completed.',
) => new InvalidOperationError(message);

const nestedInCompletedTransaction =
  'Cannot start a nested transaction in a transaction that has already completed.';

const rolledBackWithoutSavepoints = (cause: unknown) =>
  new InvalidOperationError({
    message:
      'Cannot commit: a nested transaction in it was rolled back, and without savepoints that rolls back the whole transaction. ' +
      'Let the error leave the transaction, or set useSavepoints: true where the driver supports it to commit the rest.',
    cause,
  });

const otherStatementsRolledBack = (cause: unknown) =>
  new InvalidOperationError({
    message:
      'Cannot commit: a nested transaction in it was rolled back, and that also undid other statements sent while it was open. ' +
      'Run nested transactions one after another, and do not use the outer one until they end.',
    cause,
  });

const nestedTransactionAlreadyOpen = () =>
  new InvalidOperationError(
    'Cannot start a nested transaction while another one is open: savepoints on one connection cannot overlap. ' +
      'Run nested transactions one after another.',
  );

const logRollbackError = (rollback: Promise<void>) =>
  rollback.catch((error: unknown) =>
    tracer.warn('db:transaction:rollback:error', { error }),
  );

const transactionLifecycle = (
  transaction: TransactionLifecycle,
  options: AbortOptions = {},
  outermost: () => {
    run: <Result>(handle: () => Promise<Result>) => Promise<Result>;
    hasEnded: () => boolean;
  } | void = () => {},
) => {
  const running = new Set<Promise<unknown>>();
  let state: 'open' | 'ended' | 'failed' = 'open';
  let beginPromise: Promise<void> | null = null;

  const hasFailed = () => state === 'failed';
  const hasEnded = () => state !== 'open' || !!outermost()?.hasEnded();

  const run = async <Result>(handle: () => Promise<Result>) => {
    const result = outermost()?.run(handle) ?? handle();
    running.add(result);
    try {
      return await result;
    } finally {
      running.delete(result);
    }
  };

  const begin = async (
    completedMessage = 'Cannot begin a transaction that has already completed.',
  ) => {
    if (hasEnded()) throw transactionAlreadyCompleted(completedMessage);
    await (beginPromise ??= run(async () => {
      try {
        Abort.throwIfAborted(options);
        await transaction.begin();
      } catch (error) {
        state = 'failed';
        throw error;
      }
    }));
  };

  const end = (handle: () => Promise<void>) =>
    run(async () => {
      state = 'ended';
      await Promise.allSettled([beginPromise, ...running]);
      if (hasFailed()) return;
      try {
        await handle();
      } catch (error) {
        state = 'failed';
        throw error;
      }
    });

  const rollback = async (error?: unknown) => {
    if (hasFailed()) return;
    if (hasEnded())
      throw transactionAlreadyCompleted(
        'Cannot roll back a transaction that has already completed.',
      );
    if (beginPromise) await end(() => transaction.rollback(error));
    else state = 'ended';
  };

  const commit = async () => {
    if (hasEnded())
      throw transactionAlreadyCompleted(
        'Cannot commit a transaction that has already completed.',
      );
    try {
      Abort.throwIfAborted(options);
    } catch (error) {
      await logRollbackError(rollback(error));
      state = 'failed';
      throw error;
    }
    if (beginPromise) await end(transaction.commit);
    else state = 'ended';
    await beginPromise;
  };

  const execute = async <Result>(handle: () => Promise<Result>) => {
    if (hasEnded()) throw transactionAlreadyCompleted();
    return run(() => begin().then(handle));
  };

  return { begin, commit, rollback, run, execute, hasEnded };
};

export type InferTransactionOptionsFromTransaction<
  C extends AnyDatabaseTransaction,
> = C['_transactionOptions'];

export interface WithDatabaseTransactionFactory<
  ConnectionType extends AnyConnection = AnyConnection,
> {
  transaction: (
    options?: InferTransactionOptionsFromConnection<ConnectionType>,
  ) => InferTransactionFromConnection<ConnectionType>;

  withTransaction<Result = never>(
    this: void,
    handle: (
      transaction: InferTransactionFromConnection<ConnectionType>,
      context: AbortContext,
    ) => Promise<TransactionResult<Result> | Result>,
    options?: InferTransactionOptionsFromConnection<ConnectionType>,
  ): Promise<Result>;
}

export type TransactionResult<Result> = { success: boolean; result: Result };

export const toTransactionResult = <Result>(
  transactionResult: TransactionResult<Result> | Result,
): TransactionResult<Result> =>
  transactionResult !== undefined &&
  transactionResult !== null &&
  typeof transactionResult === 'object' &&
  'success' in transactionResult
    ? transactionResult
    : { success: true, result: transactionResult };

export const nestedTransactionNotAllowed = () =>
  new InvalidOperationError(
    'Cannot start a nested transaction: allowNestedTransactions is false. ' +
      'Set transactionOptions: { allowNestedTransactions: true } on your pool or connection.',
  );

export const executeInTransaction = async <
  DatabaseTransactionType extends TransactionLifecycle = TransactionLifecycle,
  Result = void,
>(
  transaction: DatabaseTransactionType,
  handle: (
    transaction: DatabaseTransactionType,
    context: AbortContext,
  ) => Promise<TransactionResult<Result> | Result>,
  context: AbortContext = { abort: Abort.never },
): Promise<Result> => {
  await transaction.begin();

  let transactionResult: TransactionResult<Result>;
  try {
    Abort.throwIfAborted(context);
    transactionResult = toTransactionResult(await handle(transaction, context));
    Abort.throwIfAborted(context);
  } catch (e) {
    try {
      await transaction.rollback(e);
    } catch {
      // Rollback failure must not replace the original callback or abort error.
      throw e;
    }
    throw e;
  }

  if (!transactionResult.success) {
    await transaction.rollback();
    return transactionResult.result;
  }

  await transaction.commit();
  return transactionResult.result;
};

export const transactionFactoryWithDbClient = <
  ConnectionType extends AnyConnection = AnyConnection,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts> =
    InferTransactionOptionsFromConnection<ConnectionType>,
>({
  connection,
  defaultOptions,
  initTransaction,
}: {
  connection: () => ConnectionType;
  defaultOptions?: TransactionOptionsType | undefined;
  initTransaction: (
    connection: ConnectionType,
    options: TransactionOptionsType,
  ) => TransactionLifecycle<TransactionOptionsType> &
    Pick<DatabaseTransaction<ConnectionType>, 'execute'>;
}): WithDatabaseTransactionFactory<ConnectionType> => {
  let outermost:
    | {
        lifecycle: ReturnType<typeof transactionLifecycle>;
        transaction: ReturnType<typeof initTransaction>;
        options: TransactionOptionsType & { useSavepoints?: boolean };
      }
    | undefined;
  let active:
    | {
        begin: (completedMessage?: string) => Promise<void>;
        statements: () => number;
      }
    | undefined;
  let level = 1;
  let commitError: InvalidOperationError | undefined;

  const resolveOptions = (
    perCallOptions?: TransactionOptionsType,
  ): TransactionOptionsType => {
    const timeouts = mergeSQLTimeouts<SQLTimeouts>(
      defaultOptions?.timeouts,
      perCallOptions?.timeouts,
    );
    return Object.assign(
      {},
      defaultOptions,
      perCallOptions,
      timeouts === undefined ? {} : { timeouts },
    );
  };

  const databaseTransaction = (
    options: TransactionOptionsType,
    timeouts: SQLTimeouts | undefined,
    outer?: typeof active,
  ): DatabaseTransaction<ConnectionType> => {
    let variant: TransactionLifecycle;
    let startedIn: typeof outermost;
    let openedIn: typeof active;
    let ownStatements = 0;

    const lifecycle = transactionLifecycle(
      {
        begin: () => {
          variant = outer || active ? nested() : notNested();
          return variant.begin();
        },
        commit: () => variant.commit(),
        rollback: (error) => variant.rollback(error),
      },
      options,
      () =>
        startedIn?.lifecycle === lifecycle ? undefined : startedIn?.lifecycle,
    );

    const current = {
      begin: lifecycle.begin,
      statements: (): number => ownStatements + (openedIn?.statements() ?? 0),
    };

    const notNested = (): TransactionLifecycle => {
      const transaction = initTransaction(connection(), options);

      const end = () => {
        outermost = undefined;
        active = undefined;
      };

      const rollback = async (error: unknown) => {
        end();
        await transaction.rollback(error);
      };

      return {
        begin: async () => {
          startedIn = outermost = { lifecycle, transaction, options };
          active = current;
          level = 1;
          commitError = undefined;
          try {
            await connection().open({ abort: Abort.from(options) });
            await transaction.begin();
          } catch (error) {
            end();
            throw error;
          }
        },
        commit: async () => {
          if (commitError) {
            const error = commitError;
            await logRollbackError(rollback(error));
            throw error;
          }
          end();
          await transaction.commit();
        },
        rollback,
      };
    };

    const nested = (): TransactionLifecycle => {
      let savepoint: TransactionLifecycle | undefined;
      let statementsBefore = 0;
      let restoreTimeouts: (() => Promise<void>) | undefined;

      const close = () => {
        if (active !== current) return;
        active = openedIn;
        level--;
      };

      const undo = async (cause: unknown) => {
        if (!savepoint) {
          commitError ??= rolledBackWithoutSavepoints(cause);
          return;
        }
        if (openedIn?.statements() !== statementsBefore)
          commitError ??= otherStatementsRolledBack(cause);
        try {
          await savepoint.rollback(cause);
        } catch (error) {
          commitError ??= otherStatementsRolledBack(error);
          throw error;
        }
      };

      return {
        begin: async () => {
          const { allowNestedTransactions } = outer
            ? options
            : outermost!.options;
          if (!allowNestedTransactions) throw nestedTransactionNotAllowed();
          await (outer ?? active)!.begin(nestedInCompletedTransaction);
          if (!outermost || !active)
            throw transactionAlreadyCompleted(nestedInCompletedTransaction);

          const { transaction } = outermost;
          const { useSavepoints } = outermost.options;
          if (!transaction.setTimeouts) rejectSQLTimeouts(timeouts);
          if (useSavepoints && outer && outer !== active)
            throw nestedTransactionAlreadyOpen();

          startedIn = outermost;
          openedIn = active;
          statementsBefore = openedIn.statements();
          try {
            if (useSavepoints) {
              active = current;
              savepoint = transaction.savepoint?.(++level);
            }
            await savepoint?.begin();
            if (!timeouts) return;
            try {
              restoreTimeouts = await transaction.setTimeouts?.(timeouts);
            } catch (error) {
              if (savepoint) await undo(error);
              throw error;
            }
          } catch (error) {
            close();
            throw error;
          }
        },
        commit: async () => {
          try {
            await restoreTimeouts?.();
            await savepoint?.commit();
          } catch (error) {
            await logRollbackError(undo(error));
            throw error;
          } finally {
            close();
          }
        },
        rollback: async (error) => {
          try {
            await restoreTimeouts?.();
          } finally {
            await undo(error).finally(close);
          }
        },
      };
    };

    const nestedTransaction = (
      perCallOptions?: DatabaseTransactionOptions<
        InferTimeoutsFromConnection<ConnectionType>
      >,
    ) =>
      databaseTransaction(
        {
          ...options,
          ...perCallOptions,
          allowNestedTransactions:
            !!options.allowNestedTransactions &&
            (perCallOptions?.allowNestedTransactions ?? true),
        },
        perCallOptions?.timeouts,
        current,
      );

    return {
      driverType: connection().driverType,
      connection: connection(),
      begin: () => lifecycle.begin(),
      commit: lifecycle.commit,
      rollback: lifecycle.rollback,
      execute: sqlExecutorInConnection((handle) =>
        lifecycle.execute(() => {
          ownStatements++;
          return handle(startedIn!.transaction);
        }),
      ),
      transaction: nestedTransaction,
      withTransaction: async (handle, nestedOptions) => {
        const nested = nestedTransaction(nestedOptions);
        return executeInTransaction(nested, handle, {
          abort: Abort.from(nested._transactionOptions),
        });
      },
      _transactionOptions: options,
    };
  };

  const transaction = (perCallOptions?: TransactionOptionsType) => {
    const options = resolveOptions(perCallOptions);
    Abort.throwIfAborted(options);
    return databaseTransaction(
      options,
      perCallOptions?.timeouts,
    ) as InferTransactionFromConnection<ConnectionType>;
  };

  return {
    transaction,
    withTransaction: async (handle, perCallOptions) => {
      const started = transaction(perCallOptions);
      return executeInTransaction(started, handle, {
        abort: Abort.from(started._transactionOptions as AbortOptions),
      });
    },
  };
};

export const transactionFactoryWithConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  driverType: ConnectionType['driverType'],
  withConnection: <Result>(
    handle: (
      connection: WithDatabaseTransactionFactory<ConnectionType>,
      context: AbortContext,
    ) => Promise<Result>,
    options?: AbortOptions,
  ) => Promise<Result>,
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    const ended = Promise.withResolvers<void>();
    let closePromise: Promise<void> | null = null;
    let transaction: InferTransactionFromConnection<ConnectionType> | null =
      null;

    const closeAfter = async (result: Promise<void> | undefined) => {
      try {
        await result;
      } finally {
        ended.resolve();
        await closePromise;
      }
    };

    const lifecycle = transactionLifecycle(
      {
        begin: () =>
          new Promise<void>((resolve, reject) => {
            const acquisition = Abort.scope(Abort.from(options));
            closePromise = withConnection(
              async (connection) => {
                acquisition.dispose();
                const opened = connection.transaction(options);
                await opened.begin();
                transaction = opened;
                resolve();
                await ended.promise;
              },
              { abort: acquisition },
            );
            closePromise.catch(reject);
          }),
        commit: () => closeAfter(transaction?.commit()),
        rollback: (error) => closeAfter(transaction?.rollback(error)),
      },
      options,
    );

    const nested = (): WithDatabaseTransactionFactory<ConnectionType> =>
      transactionFactoryWithConnection(driverType, async (handle) => {
        await lifecycle.begin(nestedInCompletedTransaction);
        return handle(transaction!, { abort: Abort.from(options) });
      });

    const withTransaction: WithDatabaseTransactionFactory<ConnectionType>['withTransaction'] =
      async (handle, nestedOptions) =>
        nested().withTransaction(handle, nestedOptions);

    return {
      driverType,
      get connection() {
        if (!transaction)
          throw new InvalidOperationError(
            'Transaction not started - call begin() first',
          );
        return transaction.connection as ConnectionType;
      },
      begin: () => lifecycle.begin(),
      commit: lifecycle.commit,
      rollback: lifecycle.rollback,
      execute: sqlExecutorInConnection((handle) =>
        lifecycle.execute(() => handle(transaction!)),
      ),
      transaction: (
        nestedOptions?: InferTransactionOptionsFromConnection<ConnectionType>,
      ) => nested().transaction(nestedOptions),
      withTransaction,
      _transactionOptions: { ...options },
    };
  },
  withTransaction: async (handle, options) => {
    let transactionPromise: Promise<unknown> = Promise.resolve();
    try {
      return await withConnection(
        (connection, context) => {
          const withTransaction = connection.withTransaction;
          const result = withTransaction(
            (transaction) => handle(transaction, context),
            options,
          );
          transactionPromise = result;
          return result;
        },
        { abort: Abort.from(options) },
      );
    } catch (error) {
      await Promise.allSettled([transactionPromise]);
      throw error;
    }
  },
});
