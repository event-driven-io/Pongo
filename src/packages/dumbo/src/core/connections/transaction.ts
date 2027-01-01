import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
  sqlExecutorRunBy,
  type SQLExecutor,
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
  isCompleted: () => boolean;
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

export type ConnectionTransactions = {
  nesting: TransactionNestingCounter;
  root?:
    | {
        begun: Promise<void>;
        isBeginning: boolean;
        allowNestedTransactions: boolean;
        useSavepoints: boolean;
        commit: DatabaseTransaction['commit'];
        rollback: DatabaseTransaction['rollback'];
      }
    | undefined;
};

export const connectionTransactions = (): ConnectionTransactions => ({
  nesting: transactionNestingCounter(),
});

const transactionCompleted = (operation: string) =>
  new InvalidOperationError(
    `Cannot ${operation} a transaction that has already completed.`,
  );

const transactionNotStarted = (operation: string) =>
  new InvalidOperationError(
    `Cannot ${operation} a transaction that has not been started.`,
  );

const queryBeforeBegin = () =>
  new InvalidOperationError(
    'Transaction has not been started. Call begin() first.',
  );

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
    transactions?: ConnectionTransactions | undefined;
    useSavepoints?: boolean | undefined;
  },
): Pick<
  DatabaseTransaction,
  'begin' | 'commit' | 'rollback' | 'isCompleted'
> & {
  executeIn: <Capabilities extends SQLExecutorCapabilities>(
    executor: SQLExecutor<Capabilities>,
  ) => SQLExecutor<Capabilities>;
} => {
  const transactions = options?.transactions ?? connectionTransactions();
  const { nesting } = transactions;
  let state:
    'idle' | 'active' | 'ending' | 'completed' | 'failed' | 'neverBegan' =
    'idle';
  let level = 0;
  const running = new Set<Promise<unknown>>();

  const isCompleted = () =>
    state === 'completed' || state === 'failed' || state === 'neverBegan';

  const ensureNotCompleted = (operation: string) => {
    if (state === 'ending' || isCompleted())
      throw transactionCompleted(operation);
  };

  const ensureStarted = (operation: string) => {
    if (state === 'idle') finish('neverBegan');
    if (state === 'neverBegan') throw transactionNotStarted(operation);
    ensureNotCompleted(operation);
  };

  const runQuery = async <Result>(
    query: () => Promise<Result>,
  ): Promise<Result> => {
    if (state === 'idle' || state === 'neverBegan') throw queryBeforeBegin();
    ensureNotCompleted('execute a query in');
    const { root } = transactions;
    const result = root?.isBeginning ? root.begun.then(query) : query();
    running.add(result);
    try {
      return await result;
    } finally {
      running.delete(result);
    }
  };

  const acceptNoMoreQueries = async () => {
    if (level === 1) state = 'ending';
    if (running.size > 0) await Promise.allSettled(running);
  };

  const finish = (finished: 'completed' | 'failed' | 'neverBegan') => {
    state = finished;
    options?.onTransactionFinished?.();
  };

  const leaveLevel = () => {
    nesting.decrement();
    level--;
  };

  const beginRoot = async () => {
    const root = {
      begun: backend.begin(),
      isBeginning: true,
      allowNestedTransactions: options?.allowNestedTransactions ?? false,
      useSavepoints: options?.useSavepoints ?? false,
      commit: backend.commit,
      rollback: backend.rollback,
    };
    transactions.root = root;
    try {
      await root.begun;
    } catch (error) {
      if (transactions.root === root) transactions.root = undefined;
      throw error;
    } finally {
      root.isBeginning = false;
    }
  };

  const beginNested = async (
    root: NonNullable<ConnectionTransactions['root']>,
  ) => {
    await root.begun;
    if (root.useSavepoints) await backend.savepoint?.(nesting.level);
  };

  const begin = async () => {
    ensureNotCompleted('begin');
    const { root } = transactions;

    try {
      if (state === 'idle') Abort.throwIfAborted(options);
      if (root && !root.allowNestedTransactions)
        throw nestedTransactionNotAllowed();

      state = 'active';
      nesting.increment();
      level++;
      try {
        await (root ? beginNested(root) : beginRoot());
      } catch (error) {
        leaveLevel();
        throw error;
      }
    } catch (error) {
      if (level === 0) finish('failed');
      throw error;
    }
  };

  const endRoot = async (
    end: (
      root: Pick<DatabaseTransaction, 'commit' | 'rollback'>,
    ) => Promise<void>,
  ) => {
    const root = transactions.root ?? backend;
    leaveLevel();
    transactions.root = undefined;
    try {
      await end(root);
      finish('completed');
    } catch (error) {
      finish('failed');
      throw error;
    }
  };

  const endNested = async (end: (() => Promise<void>) | undefined) => {
    const isLast = level === 1;
    try {
      if (transactions.root?.useSavepoints) await end?.();
      leaveLevel();
      if (isLast) finish('completed');
    } catch (error) {
      if (isLast) {
        await backend.rollbackToSavepoint?.(nesting.level).catch(() => {});
        leaveLevel();
        finish('failed');
      }
      throw error;
    }
  };

  const rollback = async (error?: unknown) => {
    if (state === 'failed') return;
    ensureStarted('roll back');
    await acceptNoMoreQueries();

    if (nesting.level > 1)
      await endNested(() =>
        Promise.resolve(backend.rollbackToSavepoint?.(nesting.level)),
      );
    else await endRoot((root) => root.rollback(error));
  };

  const commit = async () => {
    ensureStarted('commit');

    try {
      Abort.throwIfAborted(options);
    } catch (error) {
      await rollback(error).catch(() => {});
      if (isCompleted()) state = 'failed';
      throw error;
    }
    await acceptNoMoreQueries();

    if (nesting.level > 1)
      await endNested(() =>
        Promise.resolve(backend.releaseSavepoint?.(nesting.level)),
      );
    else await endRoot((root) => root.commit());
  };

  return {
    begin,
    commit,
    rollback,
    isCompleted,
    executeIn: (executor) =>
      sqlExecutorRunBy((query) => runQuery(() => query(executor))),
  };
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
  options?: NoInfer<TransactionOptionsType>,
  context?: AbortContext,
): Promise<Result> => {
  const resolvedOptions = Object.assign(
    {},
    transaction._transactionOptions,
    options,
  );
  Abort.throwIfAborted(resolvedOptions);

  if (!resolvedOptions.allowNestedTransactions)
    throw nestedTransactionNotAllowed();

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
  getClient: () => Promise<DbClient>;
  options: TransactionOptionsType;
  transactions: ConnectionTransactions;
};

export const transactionFactoryWithDbClient = <
  ConnectionType extends AnyConnection = AnyConnection,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts> =
    InferTransactionOptionsFromConnection<ConnectionType>,
>({
  connect,
  defaultOptions,
  initTransaction,
  transactions = connectionTransactions(),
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
  transactions?: ConnectionTransactions | undefined;
}): WithDatabaseTransactionFactory<ConnectionType> => {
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

  const createTransaction = (options: TransactionOptionsType) => {
    Abort.throwIfAborted(options);

    let client: ReturnType<typeof connect> | undefined;
    return initTransaction({
      getClient: () => (client ??= connect({ abort: Abort.from(options) })),
      options,
      transactions,
    });
  };

  return {
    transaction: (options) => createTransaction(resolveOptions(options)),
    withTransaction: (handle, perCallOptions) => {
      const options = resolveOptions(perCallOptions);
      const abortRejection = Abort.rejectIfAborted(options);
      if (abortRejection) return abortRejection;

      const transaction = createTransaction(options);
      if (
        perCallOptions?.timeouts !== undefined &&
        transactions.root?.allowNestedTransactions
      )
        return transaction.withTransaction(
          (_nested, context) => handle(transaction, context),
          { ...perCallOptions, allowNestedTransactions: true },
        );

      return executeInTransaction(transaction, handle, {
        abort: Abort.from(options),
      });
    },
  };
};

export const transactionOnAcquiredConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  driverType: ConnectionType['driverType'],
  acquire: (context: AbortContext) => Promise<ConnectionType>,
  options?: InferTransactionOptionsFromConnection<ConnectionType>,
): InferTransactionFromConnection<ConnectionType> => {
  Abort.throwIfAborted(options);

  type Acquired = {
    connection: ConnectionType;
    transaction: InferTransactionFromConnection<ConnectionType>;
  };
  let acquiring: Promise<Acquired> | undefined;
  let acquired: Acquired | undefined;
  let acquireFailed = false;

  const open = () =>
    (acquiring ??= acquire({ abort: Abort.from(options) }).then(
      (connection) =>
        (acquired = {
          connection,
          transaction: connection.transaction(options),
        }),
      (error) => {
        acquireFailed = true;
        throw error;
      },
    ));

  const run = async <Result>(
    opening: Promise<Acquired>,
    operation: (transaction: Acquired['transaction']) => Promise<Result>,
  ): Promise<Result> => {
    const { connection, transaction } = await opening;
    try {
      return await operation(transaction);
    } finally {
      if (transaction.isCompleted()) await connection.close();
    }
  };

  const transaction: DatabaseTransaction<ConnectionType> = {
    driverType,
    get connection() {
      if (!acquired)
        throw new InvalidOperationError(
          'Transaction not started - call begin() first',
        );
      return acquired.connection;
    },
    begin: () => run(open(), ({ begin }) => begin()),
    commit: async () => {
      if (!acquiring) throw transactionNotStarted('commit');
      await run(acquiring, ({ commit }) => commit());
    },
    rollback: async (error) => {
      if (!acquiring) throw transactionNotStarted('roll back');
      try {
        await run(acquiring, ({ rollback }) => rollback(error));
      } catch (rollbackError) {
        if (!acquireFailed) throw rollbackError;
      }
    },
    isCompleted: () => acquireFailed || !!acquired?.transaction.isCompleted(),
    execute: sqlExecutorRunBy(async (query) => {
      if (!acquiring) throw queryBeforeBegin();
      return query((await acquiring).transaction.execute);
    }),
    withTransaction: async (handle, nestedOptions) => {
      const isNested = !!acquiring;
      let hasBegun = false;
      try {
        return await run(open(), (acquiredTransaction) =>
          acquiredTransaction.withTransaction((_, context) => {
            hasBegun = true;
            return handle(transaction, context);
          }, nestedOptions),
        );
      } catch (error) {
        if (!isNested && !hasBegun && !transaction.isCompleted()) {
          const refused = acquired;
          acquiring = acquired = undefined;
          await refused?.connection.close();
        }
        throw error;
      }
    },
    _transactionOptions: { ...options },
  };

  return transaction;
};
