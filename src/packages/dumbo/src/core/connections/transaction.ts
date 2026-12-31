import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
  rejectSQLTimeouts,
  sqlExecutorInAmbientConnection,
  type SQLExecutorCapabilities,
  type SQLExplain,
  type SQLTimeouts,
  type WithSQLExecutor,
} from '../execute';
import { Abort, type AbortContext, type AbortOptions } from '../taskProcessing';
import type {
  AnyConnection,
  InferDbClientFromConnection,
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

export type TransactionNestingCounter = {
  increment: () => void;
  decrement: () => void;
  reset: () => void;
  level: number;
};

export const transactionNestingCounter = (): TransactionNestingCounter => {
  let transactionLevel = 0;

  return {
    reset: () => {
      transactionLevel = 0;
    },
    increment: () => {
      transactionLevel++;
    },
    decrement: () => {
      transactionLevel--;

      if (transactionLevel < 0) {
        throw new InvalidOperationError('Transaction level is out of bounds');
      }
    },
    get level() {
      return transactionLevel;
    },
  };
};

export const databaseTransaction = (
  backend: Pick<DatabaseTransaction, 'begin' | 'commit' | 'rollback'> & {
    savepoint?: ((level: number) => Promise<void>) | undefined;
    releaseSavepoint?: ((level: number) => Promise<void>) | undefined;
    rollbackToSavepoint?: ((level: number) => Promise<void>) | undefined;
  },
  options?: {
    abort?: AbortOptions['abort'];
    allowNestedTransactions?: boolean | undefined;
    onTransactionFinished?: (() => void) | undefined;
    useSavepoints?: boolean | undefined;
  },
): Pick<DatabaseTransaction, 'begin' | 'commit' | 'rollback'> => {
  const allowNestedTransactions = options?.allowNestedTransactions ?? false;
  const useSavepoints = options?.useSavepoints ?? false;
  const counter = transactionNestingCounter();
  let hasBegun = false;
  let rootBegin: Promise<void> = Promise.resolve();

  const begin = async () => {
    if (!allowNestedTransactions && hasBegun) {
      throw nestedTransactionNotAllowed();
    }
    if (allowNestedTransactions) {
      if (counter.level >= 1) {
        counter.increment();
        await rootBegin;
        if (useSavepoints && backend.savepoint) {
          await backend.savepoint(counter.level);
        }
        return;
      }
    }

    try {
      Abort.throwIfAborted(options);
      if (allowNestedTransactions) counter.increment();
      hasBegun = true;
      rootBegin = backend.begin();
      await rootBegin;
    } catch (error) {
      if (allowNestedTransactions) counter.reset();
      hasBegun = false;
      options?.onTransactionFinished?.();
      throw error;
    }
  };

  const rollback = async (error?: unknown) => {
    if (allowNestedTransactions && counter.level > 1) {
      if (useSavepoints && backend.rollbackToSavepoint) {
        await backend.rollbackToSavepoint(counter.level);
      }
      counter.decrement();
      return;
    }

    if (allowNestedTransactions) counter.reset();
    hasBegun = false;
    try {
      await backend.rollback(error);
    } finally {
      options?.onTransactionFinished?.();
    }
  };

  const commit = async () => {
    if (hasBegun) {
      try {
        Abort.throwIfAborted(options);
      } catch (error) {
        try {
          await rollback(error);
        } catch {
          throw error;
        }
        throw error;
      }
    }

    if (allowNestedTransactions && counter.level > 1) {
      if (useSavepoints && backend.releaseSavepoint) {
        await backend.releaseSavepoint(counter.level);
      }
      counter.decrement();
      return;
    }

    if (allowNestedTransactions) counter.reset();
    hasBegun = false;
    try {
      await backend.commit();
    } finally {
      options?.onTransactionFinished?.();
    }
  };

  return { begin, commit, rollback };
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

type TransactionLifecycle = {
  begin: () => Promise<void>;
  commit: () => Promise<void>;
  rollback: (error?: unknown) => Promise<void>;
};

type NestedTransactionLifecycle<
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts>,
> = TransactionLifecycle & {
  _transactionOptions: TransactionOptionsType;
};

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

const resolveNestedTransactionOptions = <
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts>,
>(
  transaction: { _transactionOptions: TransactionOptionsType },
  options?: TransactionOptionsType,
): TransactionOptionsType => {
  const resolvedOptions = Object.assign(
    {},
    transaction._transactionOptions,
    options,
  );
  Abort.throwIfAborted(resolvedOptions);

  if (!resolvedOptions.allowNestedTransactions)
    throw nestedTransactionNotAllowed();

  return resolvedOptions;
};

export const executeInNestedTransaction = async <
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts> =
    DatabaseTransactionOptions<SQLTimeouts>,
  DatabaseTransactionType extends
    NestedTransactionLifecycle<TransactionOptionsType> =
    NestedTransactionLifecycle<TransactionOptionsType>,
  Result = void,
>(
  transaction: DatabaseTransactionType,
  handle: (
    transaction: DatabaseTransactionType,
    context: AbortContext,
  ) => Promise<TransactionResult<Result> | Result>,
  options?: TransactionOptionsType,
  context?: AbortContext,
): Promise<Result> => {
  const resolvedOptions = resolveNestedTransactionOptions(transaction, options);

  return executeInTransaction(
    transaction,
    handle,
    context ?? { abort: Abort.from(resolvedOptions) },
  );
};

export type DbClientTransactionContext<
  DbClient,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts>,
> = {
  client: Promise<DbClient>;
  options: TransactionOptionsType;
  onTransactionFinished: () => void;
};

export const transactionFactoryWithDbClient = <
  ConnectionType extends AnyConnection = AnyConnection,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts> =
    InferTransactionOptionsFromConnection<ConnectionType>,
>({
  connect,
  defaultOptions,
  initTransaction,
}: {
  connect: (
    context: AbortContext,
  ) => Promise<InferDbClientFromConnection<ConnectionType>>;
  defaultOptions?: TransactionOptionsType | undefined;
  initTransaction: (
    context: DbClientTransactionContext<
      InferDbClientFromConnection<ConnectionType>,
      TransactionOptionsType
    >,
  ) => InferTransactionFromConnection<ConnectionType>;
}): WithDatabaseTransactionFactory<ConnectionType> => {
  let active:
    | {
        transaction: InferTransactionFromConnection<ConnectionType>;
        options: TransactionOptionsType;
      }
    | undefined = undefined;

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

  const clearActiveTransaction = (
    transaction: InferTransactionFromConnection<ConnectionType>,
  ) => {
    if (active?.transaction === transaction) active = undefined;
  };

  const getOrCreateActiveTransaction = (options: TransactionOptionsType) => {
    Abort.throwIfAborted(options);

    if (active) return active.transaction;

    const transaction = initTransaction({
      client: connect({ abort: Abort.from(options) }),
      options,
      onTransactionFinished: () => clearActiveTransaction(transaction),
    });
    active = { transaction, options };
    return transaction;
  };

  return {
    transaction: (options) =>
      getOrCreateActiveTransaction(resolveOptions(options)),
    withTransaction: (handle, perCallOptions) => {
      const options = resolveOptions(perCallOptions);
      const abortRejection = Abort.rejectIfAborted(options);
      if (abortRejection) return abortRejection;

      const current = active;
      if (
        current &&
        perCallOptions?.timeouts !== undefined &&
        current.options.allowNestedTransactions
      )
        return current.transaction.withTransaction(
          (_nested, context) => handle(current.transaction, context),
          perCallOptions,
        );

      return executeInTransaction(
        getOrCreateActiveTransaction(options),
        handle,
        {
          abort: Abort.from(options),
        },
      );
    },
  };
};

const wrapInConnectionClosure = async <
  ConnectionType extends AnyConnection = AnyConnection,
  Result = unknown,
>(
  connection: ConnectionType,
  handle: () => Promise<Result>,
) => {
  try {
    return await handle();
  } finally {
    await connection.close();
  }
};

const poolTransactionLifecycle = <ConnectionType extends AnyConnection>({
  isOpened,
  release,
}: {
  isOpened: () => boolean;
  release: () => void | Promise<void>;
}) => {
  type GetTransaction = () =>
    | InferTransactionFromConnection<ConnectionType>
    | Promise<InferTransactionFromConnection<ConnectionType>>;

  const levels = transactionNestingCounter();
  let previous: Promise<unknown> | undefined;
  let hasEnded = false;
  let hasCommitFailed = false;
  let hasUnstartedCommitFailed = false;

  const inOrder = <Result>(run: () => Promise<Result>): Promise<Result> => {
    const current = previous ? previous.then(run) : run();
    const settled = Promise.allSettled([current]).then(() => {
      if (previous === settled) previous = undefined;
    });
    previous = settled;
    return current;
  };

  const ensureNotEnded = (operation?: string) => {
    if (hasEnded)
      throw new InvalidOperationError(
        operation
          ? `Cannot ${operation} a transaction that has already completed.`
          : 'Transaction has already completed.',
      );
  };

  const endLevel = async (end: () => Promise<void>) => {
    if (levels.level > 1) {
      await end();
      levels.decrement();
      return;
    }
    levels.decrement();
    hasEnded = true;
    try {
      await end();
    } finally {
      await release();
    }
  };

  const endUnstarted = async (end: () => Promise<void>) => {
    try {
      await end();
      hasEnded = true;
    } finally {
      await release();
    }
  };

  return {
    isActive: () => levels.level > 0,
    ensureNotEnded,
    afterPrevious: async <Result>(
      get: () => Result | Promise<Result>,
    ): Promise<Result> => {
      if (previous) await previous;
      ensureNotEnded();
      return get();
    },
    begin: (getTransaction: GetTransaction) =>
      inOrder(async () => {
        ensureNotEnded('begin');
        levels.increment();
        try {
          await (await getTransaction()).begin();
        } catch (error) {
          levels.decrement();
          if (levels.level === 0) await release();
          throw error;
        }
      }),
    commit: (getTransaction: GetTransaction) =>
      inOrder(async () => {
        ensureNotEnded('commit');
        const commit = async () => (await getTransaction()).commit();

        if (levels.level === 0) {
          if (!isOpened())
            throw new InvalidOperationError('Transaction not started');
          try {
            return await endUnstarted(commit);
          } catch (error) {
            hasUnstartedCommitFailed = true;
            throw error;
          }
        }
        try {
          await endLevel(commit);
        } catch (error) {
          hasCommitFailed = hasEnded;
          if (hasEnded) throw error;
          const { abort } = (await getTransaction())
            ._transactionOptions as AbortOptions;
          if (abort?.signal.aborted) levels.decrement();
          throw error;
        }
      }),
    rollback: (getTransaction: GetTransaction, error?: unknown) =>
      inOrder(async () => {
        if (hasCommitFailed) return;
        ensureNotEnded('roll back');
        const rollback = async () => (await getTransaction()).rollback(error);

        if (levels.level > 0) return endLevel(rollback);
        if (isOpened()) return endUnstarted(rollback);
        if (hasUnstartedCommitFailed)
          throw new InvalidOperationError(
            'Cannot roll back a transaction that has not been started.',
          );
      }),
    withTransaction: async <Result>(
      getTransaction: () => InferTransactionFromConnection<ConnectionType>,
      handle: (
        transaction: InferTransactionFromConnection<ConnectionType>,
        context: AbortContext,
      ) => Promise<TransactionResult<Result> | Result>,
      options?: AnyDatabaseTransaction['_transactionOptions'],
    ): Promise<Result> => {
      if (previous) await previous;
      ensureNotEnded('begin');

      let hasStarted = false;
      levels.increment();
      try {
        return await getTransaction().withTransaction<Result>(
          (nested, context) => {
            hasStarted = true;
            return handle(nested, context);
          },
          options,
        );
      } finally {
        if (levels.level > 0) levels.decrement();
        if (levels.level === 0) {
          if (hasStarted) hasEnded = true;
          await release();
        }
      }
    },
  };
};

export const transactionFactoryWithNewConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  connect: (context: AbortContext) => ConnectionType,
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    const open = () => {
      const connection = connect({ abort: Abort.from(options) });
      const transaction = connection.transaction(
        options,
      ) as InferTransactionFromConnection<ConnectionType>;
      return { connection, transaction };
    };

    let { connection, transaction } = open();
    let isOpened = true;

    const lifecycle = poolTransactionLifecycle<ConnectionType>({
      isOpened: () => isOpened,
      release: async () => {
        if (!isOpened) return;
        isOpened = false;
        await connection.close();
      },
    });

    const openedTransaction = () => {
      lifecycle.ensureNotEnded();
      if (!isOpened) {
        ({ connection, transaction } = open());
        isOpened = true;
      }
      return transaction;
    };

    const tx: InferTransactionFromConnection<ConnectionType> = {
      ...transaction,
      get connection() {
        return connection;
      },
      execute: sqlExecutorInAmbientConnection<ConnectionType>({
        driverType: connection.driverType,
        connection: () => lifecycle.afterPrevious(openedTransaction),
      }),
      begin: () => lifecycle.begin(openedTransaction),
      commit: () => lifecycle.commit(() => transaction),
      rollback: (error) => lifecycle.rollback(() => transaction, error),
      withTransaction: async (handle, nestedOptions) => {
        resolveNestedTransactionOptions(tx, nestedOptions);
        return lifecycle.withTransaction(
          openedTransaction,
          (_, context) => handle(tx, context),
          nestedOptions,
        );
      },
    };

    return tx;
  },
  withTransaction: (handle, options) => {
    const abortRejection = Abort.rejectIfAborted(options);
    if (abortRejection) return abortRejection;

    const connection = connect({ abort: Abort.from(options) });
    const withTx =
      connection.withTransaction as WithDatabaseTransactionFactory<ConnectionType>['withTransaction'];
    return wrapInConnectionClosure(connection, () => withTx(handle, options));
  },
});

export const transactionFactoryWithAmbientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  connect: (context: AbortContext) => ConnectionType,
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    const connection = connect({ abort: Abort.from(options) });
    let transaction: InferTransactionFromConnection<ConnectionType> | null =
      null;

    const lifecycle = poolTransactionLifecycle<ConnectionType>({
      isOpened: () => false,
      release: () => {
        transaction = null;
      },
    });

    const joinedTransaction = () =>
      (transaction ??= connection.transaction(
        options,
      ) as InferTransactionFromConnection<ConnectionType>);

    const tx: DatabaseTransaction<ConnectionType> = {
      driverType: connection.driverType,
      connection,
      execute: sqlExecutorInAmbientConnection<ConnectionType>({
        driverType: connection.driverType,
        connection: () =>
          lifecycle.afterPrevious(() =>
            lifecycle.isActive() ? joinedTransaction() : connection,
          ),
      }),
      begin: () => lifecycle.begin(joinedTransaction),
      commit: () => lifecycle.commit(joinedTransaction),
      rollback: (error) => lifecycle.rollback(joinedTransaction, error),
      withTransaction: async (handle, nestedOptions) => {
        resolveNestedTransactionOptions(tx, nestedOptions);
        return lifecycle.withTransaction(
          joinedTransaction,
          (_, context) => handle(tx, context),
          nestedOptions,
        );
      },
      _transactionOptions: {
        ...connection._connectionOptions.transactionOptions,
        ...options,
      },
    };

    return tx;
  },
  withTransaction: (handle, options) => {
    const abortRejection = Abort.rejectIfAborted(options);
    if (abortRejection) return abortRejection;

    const connection = connect({ abort: Abort.from(options) });
    const withTx =
      connection.withTransaction as WithDatabaseTransactionFactory<ConnectionType>['withTransaction'];
    return withTx(handle, options);
  },
});

export const transactionFactoryWithAsyncAmbientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  driverType: ConnectionType['driverType'],
  connect: (context: AbortContext) => Promise<ConnectionType>,
  close?: (connection: ConnectionType) => void | Promise<void>,
): WithDatabaseTransactionFactory<ConnectionType> => {
  close ??= () => Promise.resolve();
  return {
    transaction: (options) => {
      Abort.throwIfAborted(options);

      type OpenedTransaction = {
        connecting: Promise<ConnectionType>;
        connection?: ConnectionType;
        transaction: Promise<InferTransactionFromConnection<ConnectionType>>;
      };
      let opened: OpenedTransaction | null = null;

      const open = (): OpenedTransaction => {
        const connecting = connect({ abort: Abort.from(options) });
        const current: OpenedTransaction = {
          connecting,
          transaction: connecting.then((connection) => {
            current.connection = connection;
            return connection.transaction(options);
          }),
        };
        return current;
      };

      const release = async () => {
        const current = opened;
        opened = null;
        const [connected] = await Promise.allSettled([current?.connecting]);
        if (connected.status === 'fulfilled' && connected.value)
          await close(connected.value);
      };

      const lifecycle = poolTransactionLifecycle<ConnectionType>({
        isOpened: () => opened !== null,
        release,
      });

      const openedTransaction = async () => {
        lifecycle.ensureNotEnded();
        try {
          return await (opened ??= open()).transaction;
        } catch (error) {
          if (!lifecycle.isActive()) await release();
          throw error;
        }
      };

      const tx: DatabaseTransaction<ConnectionType> = {
        driverType,
        get connection() {
          lifecycle.ensureNotEnded('use the connection of');
          if (!opened?.connection) {
            throw new InvalidOperationError(
              'Transaction not started - call begin() first',
            );
          }
          return opened.connection;
        },
        execute: sqlExecutorInAmbientConnection<ConnectionType>({
          driverType,
          connection: () => lifecycle.afterPrevious(openedTransaction),
        }),
        begin: () => lifecycle.begin(openedTransaction),
        commit: () => lifecycle.commit(() => opened!.transaction),
        rollback: (error?: unknown) =>
          lifecycle.rollback(() => opened!.transaction, error),
        withTransaction: async (handle, nestedOptions) => {
          rejectSQLTimeouts(nestedOptions?.timeouts);
          return executeInNestedTransaction(tx, handle, nestedOptions);
        },
        _transactionOptions: options ?? {},
      };

      return tx;
    },
    withTransaction: async (handle, options) => {
      Abort.throwIfAborted(options);

      const conn = await connect({ abort: Abort.from(options) });
      try {
        const withTx =
          conn.withTransaction as WithDatabaseTransactionFactory<ConnectionType>['withTransaction'];
        return await withTx(handle, options);
      } finally {
        await close(conn);
      }
    },
  };
};
