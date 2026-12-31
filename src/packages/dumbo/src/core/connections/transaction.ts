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

const releaseWhenFinished = (release: () => void | Promise<void>) => {
  let isFinished = false;

  return {
    onTransactionFinished: () => {
      isFinished = true;
    },
    run: async <Result>(handle: () => Promise<Result>): Promise<Result> => {
      try {
        return await handle();
      } finally {
        if (isFinished) {
          isFinished = false;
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

    const connection = connect({ abort: Abort.from(options) });
    let isClosed = false;
    const { onTransactionFinished, run } = releaseWhenFinished(() => {
      isClosed = true;
      return connection.close();
    });
    const transaction = connection.transaction(options, {
      onTransactionFinished,
    }) as InferTransactionFromConnection<ConnectionType>;

    return {
      ...transaction,
      begin: () => run(() => transaction.begin()),
      commit: () => run(() => transaction.commit()),
      rollback: (error) =>
        run(async () => {
          if (!isClosed) await transaction.rollback(error);
        }),
      withTransaction: (handle, nestedOptions) =>
        run(() => transaction.withTransaction(handle, nestedOptions)),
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
    const transaction = connection.transaction(options);

    return {
      ...transaction,
      commit: () => transaction.commit(),
      rollback: () => transaction.rollback(),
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
      let status: 'new' | 'active' | 'completed' = 'new';

      const { onTransactionFinished, run } = releaseWhenFinished(async () => {
        const connection = conn;
        conn = null;
        innerTx = null;
        if (status === 'active') status = 'completed';
        if (connection) await close(connection);
      });

      const ensureNotCompleted = (operation: string) => {
        if (status === 'completed')
          throw new InvalidOperationError(
            `Cannot ${operation} a transaction that has already completed.`,
          );
      };

      const connectTransaction = async () => {
        try {
          conn = await connect({ abort: Abort.from(options) });
          return conn.transaction(options, {
            onTransactionFinished,
          }) as InferTransactionFromConnection<ConnectionType>;
        } catch (error) {
          onTransactionFinished();
          throw error;
        }
      };

      const connectedTransaction = async () => {
        if (status === 'completed')
          throw new InvalidOperationError('Transaction has already completed.');
        return (innerTx ??= connectTransaction());
      };

      const tx: DatabaseTransaction<ConnectionType> = {
        driverType,
        get connection() {
          ensureNotCompleted('use the connection of');
          if (!conn) {
            throw new InvalidOperationError(
              'Transaction not started - call begin() first',
            );
          }
          return conn;
        },
        execute: {
          explain: async (sql, queryOptions) => {
            const tx = await connectedTransaction();
            return tx.execute.explain(sql, queryOptions);
          },
          query: async (sql, queryOptions) => {
            const tx = await connectedTransaction();
            return tx.execute.query(sql, queryOptions);
          },
          batchQuery: async (sqls, queryOptions) => {
            const tx = await connectedTransaction();
            return tx.execute.batchQuery(sqls, queryOptions);
          },
          command: async (sql, commandOptions) => {
            const tx = await connectedTransaction();
            return tx.execute.command(sql, commandOptions);
          },
          batchCommand: async (sqls, commandOptions) => {
            const tx = await connectedTransaction();
            return tx.execute.batchCommand(sqls, commandOptions);
          },
        },
        begin: () =>
          run(async () => {
            ensureNotCompleted('begin');
            const tx = await connectedTransaction();
            await tx.begin();
            status = 'active';
          }),
        commit: () =>
          run(async () => {
            ensureNotCompleted('commit');
            if (!innerTx) {
              throw new InvalidOperationError('Transaction not started');
            }
            await (await innerTx).commit();
          }),
        rollback: (error?: unknown) =>
          run(async () => {
            ensureNotCompleted('roll back');
            if (innerTx) await (await innerTx).rollback(error);
          }),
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
