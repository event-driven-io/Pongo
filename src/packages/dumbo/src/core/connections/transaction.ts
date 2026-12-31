import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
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

export type TransactionFinishedHandler = {
  onTransactionFinished?: (() => void) | undefined;
};

export interface WithConnectionTransactionFactory<
  ConnectionType extends AnyConnection = AnyConnection,
> extends WithDatabaseTransactionFactory<ConnectionType> {
  transaction: (
    options?: InferTransactionOptionsFromConnection<ConnectionType>,
    handler?: TransactionFinishedHandler,
  ) => InferTransactionFromConnection<ConnectionType>;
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
  const resolvedOptions = Object.assign(
    {},
    transaction._transactionOptions,
    options,
  );
  Abort.throwIfAborted(resolvedOptions);

  const allowNestedTransactions =
    resolvedOptions.allowNestedTransactions ?? false;

  if (!allowNestedTransactions) {
    throw nestedTransactionNotAllowed();
  }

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
}): WithConnectionTransactionFactory<ConnectionType> => {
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

  const getOrCreateActiveTransaction = (
    options: TransactionOptionsType,
    handler?: TransactionFinishedHandler,
  ) => {
    Abort.throwIfAborted(options);

    if (active) return active.transaction;

    const transaction = initTransaction({
      client: connect({ abort: Abort.from(options) }),
      options,
      onTransactionFinished: () => {
        clearActiveTransaction(transaction);
        handler?.onTransactionFinished?.();
      },
    });
    active = { transaction, options };
    return transaction;
  };

  return {
    transaction: (options, handler) =>
      getOrCreateActiveTransaction(resolveOptions(options), handler),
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

const transactionOwnership = ({
  isOpened,
  release,
}: {
  isOpened: () => boolean;
  release: () => void | Promise<void>;
}) => {
  let openLevels = 0;
  let isFinished = false;
  let hasEnded = false;
  let hasCommitFailed = false;

  const ensureNotEnded = (operation: string) => {
    if (hasEnded)
      throw new InvalidOperationError(
        `Cannot ${operation} a transaction that has already completed.`,
      );
  };

  const releaseWhenFinished = async () => {
    if (!isFinished) return;
    isFinished = false;
    await release();
  };

  const runToEnd = async <Result>(
    handle: () => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await handle();
    } finally {
      if (isFinished) hasEnded = true;
      await releaseWhenFinished();
    }
  };

  const endLevel = (handle: () => Promise<void>) =>
    runToEnd(async () => {
      openLevels--;
      const endsTransaction = openLevels === 0;
      if (endsTransaction) hasEnded = true;
      try {
        await handle();
      } catch (error) {
        if (!endsTransaction) openLevels++;
        throw error;
      } finally {
        if (endsTransaction) isFinished = true;
      }
    });

  return {
    onTransactionFinished: () => {
      isFinished = true;
    },
    hasBegun: () => openLevels > 0,
    ensureNotEnded,
    ensureUsable: () => {
      if (hasEnded)
        throw new InvalidOperationError('Transaction has already completed.');
    },
    begin: async (handle: () => Promise<void>) => {
      ensureNotEnded('begin');
      openLevels++;
      try {
        await handle();
      } catch (error) {
        openLevels--;
        if (openLevels === 0) isFinished = true;
        throw error;
      } finally {
        await releaseWhenFinished();
      }
    },
    commit: async (handle: () => Promise<void>) => {
      ensureNotEnded('commit');
      if (openLevels === 0) {
        if (isOpened()) return runToEnd(handle);
        throw new InvalidOperationError('Transaction not started');
      }
      try {
        await endLevel(handle);
      } catch (error) {
        hasCommitFailed = hasEnded;
        throw error;
      }
    },
    rollback: async (handle: () => Promise<void>) => {
      if (hasEnded && hasCommitFailed) return;
      ensureNotEnded('roll back');
      if (openLevels > 0) return endLevel(handle);
      if (isOpened()) return runToEnd(handle);
    },
    run: async <Result>(handle: () => Promise<Result>) => {
      ensureNotEnded('begin');
      return runToEnd(handle);
    },
  };
};

const executeIn = <ConnectionType extends AnyConnection>(
  getTransaction: () =>
    | InferTransactionFromConnection<ConnectionType>
    | Promise<InferTransactionFromConnection<ConnectionType>>,
): DatabaseTransaction<ConnectionType>['execute'] => ({
  explain: async (sql, options) =>
    (await getTransaction()).execute.explain(sql, options),
  query: async (sql, options) =>
    (await getTransaction()).execute.query(sql, options),
  batchQuery: async (sqls, options) =>
    (await getTransaction()).execute.batchQuery(sqls, options),
  command: async (sql, options) =>
    (await getTransaction()).execute.command(sql, options),
  batchCommand: async (sqls, options) =>
    (await getTransaction()).execute.batchCommand(sqls, options),
});

export const transactionFactoryWithNewConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  connect: (context: AbortContext) => ConnectionType,
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    const ownership = transactionOwnership({
      isOpened: () => isOpened,
      release: async () => {
        if (!isOpened) return;
        isOpened = false;
        await connection.close();
      },
    });

    const open = () => {
      const connection = connect({ abort: Abort.from(options) });
      const transaction = connection.transaction(options, {
        onTransactionFinished: ownership.onTransactionFinished,
      }) as InferTransactionFromConnection<ConnectionType>;
      return { connection, transaction };
    };

    let { connection, transaction } = open();
    let isOpened = true;

    const openTransaction = () => {
      ownership.ensureUsable();
      if (!isOpened) {
        ({ connection, transaction } = open());
        isOpened = true;
      }
      return transaction;
    };

    return {
      ...transaction,
      get connection() {
        return connection;
      },
      execute: executeIn<ConnectionType>(openTransaction),
      begin: () => ownership.begin(() => openTransaction().begin()),
      commit: () => ownership.commit(() => transaction.commit()),
      rollback: (error) =>
        ownership.rollback(() => transaction.rollback(error)),
      withTransaction: (handle, nestedOptions) =>
        ownership.run(() =>
          openTransaction().withTransaction(handle, nestedOptions),
        ),
    };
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
    const ownership = transactionOwnership({
      isOpened: () => false,
      release: () => {},
    });
    const activeTransaction = () =>
      connection.transaction(options, {
        onTransactionFinished: ownership.onTransactionFinished,
      }) as InferTransactionFromConnection<ConnectionType>;

    let transaction = activeTransaction();

    return {
      ...transaction,
      execute: executeIn<ConnectionType>(() => {
        ownership.ensureUsable();
        return transaction;
      }),
      begin: () => {
        const isNested = ownership.hasBegun();
        return ownership.begin(() => {
          if (!isNested) transaction = activeTransaction();
          return transaction.begin();
        });
      },
      commit: () => ownership.commit(() => transaction.commit()),
      rollback: (error) =>
        ownership.rollback(() => transaction.rollback(error)),
      withTransaction: (handle, nestedOptions) =>
        ownership.run(() => {
          if (!ownership.hasBegun()) transaction = activeTransaction();
          return transaction.withTransaction(handle, nestedOptions);
        }),
    };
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

      let conn: ConnectionType | null = null;
      let innerTx: Promise<
        InferTransactionFromConnection<ConnectionType>
      > | null = null;

      const release = async () => {
        const connection = conn;
        conn = null;
        innerTx = null;
        if (connection) await close(connection);
      };
      const ownership = transactionOwnership({
        isOpened: () => innerTx !== null,
        release,
      });

      const connectTransaction = async () => {
        conn = await connect({ abort: Abort.from(options) });
        return conn.transaction(options, {
          onTransactionFinished: ownership.onTransactionFinished,
        }) as InferTransactionFromConnection<ConnectionType>;
      };

      const releaseIfNotBegun = async (error: unknown): Promise<never> => {
        if (!ownership.hasBegun()) await release();
        throw error;
      };

      const connectedTransaction = async () => {
        ownership.ensureUsable();
        return (innerTx ??= connectTransaction()).catch(releaseIfNotBegun);
      };

      const tx: DatabaseTransaction<ConnectionType> = {
        driverType,
        get connection() {
          ownership.ensureNotEnded('use the connection of');
          if (!conn) {
            throw new InvalidOperationError(
              'Transaction not started - call begin() first',
            );
          }
          return conn;
        },
        execute: executeIn<ConnectionType>(connectedTransaction),
        begin: () =>
          ownership.begin(async () => (await connectedTransaction()).begin()),
        commit: () => ownership.commit(async () => (await innerTx!).commit()),
        rollback: (error?: unknown) =>
          ownership.rollback(async () => (await innerTx!).rollback(error)),
        withTransaction: (handle, options) =>
          executeInNestedTransaction(tx, handle, options, {
            abort: Abort.from(options),
          }),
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
