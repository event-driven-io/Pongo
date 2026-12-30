import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
  type SQLExecutorCapabilities,
  type SQLExplain,
  type SQLQueryOptions,
  type SQLTimeouts,
  type WithSQLExecutor,
} from '../execute';
import type { QueryResultRow } from '../query';
import type { SQL } from '../sql';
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

export const transactionFactoryWithNewConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  connect: (context: AbortContext) => ConnectionType,
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    const connection = connect({ abort: Abort.from(options) });
    const transaction = connection.transaction(
      options,
    ) as InferTransactionFromConnection<ConnectionType>;

    return {
      ...transaction,
      commit: () =>
        wrapInConnectionClosure(connection, () => transaction.commit()),
      rollback: () =>
        wrapInConnectionClosure(connection, () => transaction.rollback()),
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
      let innerTx: InferTransactionFromConnection<ConnectionType> | null = null;
      let connectingPromise: Promise<void> | null = null;
      let hasBegun = false;

      const ensureConnection = async () => {
        if (conn) return innerTx!;

        if (!connectingPromise) {
          connectingPromise = (async () => {
            Abort.throwIfAborted(options);
            conn = await connect({ abort: Abort.from(options) });
            innerTx = conn.transaction(options);
          })();
        }

        await connectingPromise;
        return innerTx!;
      };

      const tx: DatabaseTransaction<ConnectionType> = {
        driverType,
        get connection() {
          if (!conn) {
            throw new InvalidOperationError(
              'Transaction not started - call begin() first',
            );
          }
          return conn;
        },
        execute: {
          explain: async (sql, queryOptions) => {
            const tx = await ensureConnection();
            return tx.execute.explain(sql, queryOptions);
          },
          query: async (sql, queryOptions) => {
            const tx = await ensureConnection();
            return tx.execute.query(sql, queryOptions);
          },
          batchQuery: async (sqls, queryOptions) => {
            const tx = await ensureConnection();
            return tx.execute.batchQuery(sqls, queryOptions);
          },
          async *stream<Result extends QueryResultRow = QueryResultRow>(
            sql: SQL,
            queryOptions?: SQLQueryOptions<
              InferTimeoutsFromConnection<ConnectionType>
            >,
          ) {
            const tx = await ensureConnection();
            yield* tx.execute.stream<Result>(sql, queryOptions);
          },
          command: async (sql, commandOptions) => {
            const tx = await ensureConnection();
            return tx.execute.command(sql, commandOptions);
          },
          batchCommand: async (sqls, commandOptions) => {
            const tx = await ensureConnection();
            return tx.execute.batchCommand(sqls, commandOptions);
          },
        },
        begin: async () => {
          const tx = await ensureConnection();
          try {
            await tx.begin();
            hasBegun = true;
          } catch (error) {
            if (hasBegun || !conn) throw error;
            const connection = conn;
            conn = null;
            innerTx = null;
            connectingPromise = null;
            await close(connection);
            throw error;
          }
        },
        commit: async () => {
          if (!innerTx) {
            throw new InvalidOperationError('Transaction not started');
          }
          try {
            return await innerTx.commit();
          } finally {
            if (conn) await close(conn);
          }
        },
        rollback: async (error?: unknown) => {
          if (!innerTx) {
            if (conn) await close(conn);
            return;
          }
          try {
            return await innerTx.rollback(error);
          } finally {
            if (conn) await close(conn);
          }
        },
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
