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

type OpenSavepoint = { level: number; includesOtherQueries: boolean };

export type ConnectionTransactions = {
  nesting: TransactionNestingCounter;
  root?:
    | {
        begun: Promise<void>;
        isOver: boolean;
        running: Set<Promise<unknown>>;
        allowNestedTransactions: boolean;
        useSavepoints: boolean;
        commitRefusal?: InvalidOperationError;
        openSavepoints: Set<OpenSavepoint>;
      }
    | undefined;
};

export type ParentTransaction = Pick<DatabaseTransaction, 'begin'> & {
  isInnermost: () => boolean;
};

export const connectionTransactions = (): ConnectionTransactions => ({
  nesting: transactionNestingCounter(),
});

const transactionCompleted = (operation: string) =>
  new InvalidOperationError(
    `Cannot ${operation} a transaction that has already completed.`,
  );

const rolledBackWithoutSavepoints = (cause: unknown) =>
  new InvalidOperationError({
    message:
      'Cannot commit: a nested transaction in it was rolled back, and without savepoints that rolls back the whole transaction. ' +
      'Let the error leave the transaction, or set useSavepoints: true where the driver supports it to commit the rest.',
    cause,
  });

const otherQueriesRolledBack = (cause: unknown) =>
  new InvalidOperationError({
    message:
      'Cannot commit: a nested transaction in it was rolled back, and that also undid other queries sent while it was open. ' +
      'Run nested transactions one after another, and do not use the outer one until they end.',
    cause,
  });

const nestedTransactionAlreadyOpen = () =>
  new InvalidOperationError(
    'Cannot start a nested transaction while another one is open: savepoints on one connection cannot overlap. ' +
      'Run nested transactions one after another.',
  );

const transactionAlreadyCompleted = () =>
  new InvalidOperationError('Transaction has already completed.');

export const databaseTransaction = <
  Capabilities extends SQLExecutorCapabilities,
>(
  backend: Pick<DatabaseTransaction, 'begin' | 'commit' | 'rollback'> & {
    execute: SQLExecutor<Capabilities>;
    setNestedTimeouts?: (() => Promise<void>) | undefined;
    restoreNestedTimeouts?: (() => Promise<void>) | undefined;
    savepoint?: ((level: number) => Promise<void>) | undefined;
    releaseSavepoint?: ((level: number) => Promise<void>) | undefined;
    rollbackToSavepoint?: ((level: number) => Promise<void>) | undefined;
  },
  options?: {
    abort?: AbortOptions['abort'];
    allowNestedTransactions?: boolean | undefined;
    onTransactionFinished?: (() => void) | undefined;
    parent?: ParentTransaction | undefined;
    transactions?: ConnectionTransactions | undefined;
    useSavepoints?: boolean | undefined;
  },
): Pick<DatabaseTransaction, 'begin' | 'commit' | 'rollback' | 'isCompleted'> &
  ParentTransaction & { execute: SQLExecutor<Capabilities> } => {
  const transactions = options?.transactions ?? connectionTransactions();
  const { nesting } = transactions;
  let state: 'idle' | 'active' | 'ending' | 'completed' | 'failed' = 'idle';
  let beginning: Promise<void> | undefined;
  let beginFailed = false;
  let root: ConnectionTransactions['root'];
  let level = 0;
  let savepoint: OpenSavepoint | undefined;
  const running = new Set<Promise<unknown>>();

  const isCompleted = () =>
    state === 'completed' ||
    state === 'failed' ||
    (level > 1 && !!root?.isOver);

  const isOver = () => state === 'ending' || isCompleted();

  const ensureNotCompleted = (operation: string) => {
    if (isOver()) throw transactionCompleted(operation);
  };

  const finish = (finished: 'completed' | 'failed') => {
    state = finished;
    if (savepoint) root?.openSavepoints.delete(savepoint);
    options?.onTransactionFinished?.();
  };

  const isInnermost = () => level === nesting.level;

  const hasSavepoints = () =>
    !!transactions.root?.useSavepoints && !!backend.rollbackToSavepoint;

  const keepRunning = async <Result>(
    work: Promise<Result>,
    ...sets: Set<Promise<unknown>>[]
  ): Promise<Result> => {
    sets.forEach((set) => set.add(work));
    try {
      return await work;
    } finally {
      sets.forEach((set) => set.delete(work));
    }
  };

  const beginRoot = async () => {
    const started = {
      begun: backend.begin(),
      isOver: false,
      running,
      allowNestedTransactions: options?.allowNestedTransactions ?? false,
      useSavepoints: options?.useSavepoints ?? false,
      openSavepoints: new Set<OpenSavepoint>(),
    };
    root = transactions.root = started;
    try {
      await started.begun;
    } catch (error) {
      if (transactions.root === started) transactions.root = undefined;
      throw error;
    }
  };

  const beginNested = async (
    started: NonNullable<ConnectionTransactions['root']>,
  ) => {
    root = started;
    await started.begun;
    if (started.isOver) throw transactionCompleted('begin');
    if (hasSavepoints()) {
      savepoint = { level, includesOtherQueries: false };
      started.openSavepoints.add(savepoint);
      await backend.savepoint?.(level);
    }
    try {
      await backend.setNestedTimeouts?.();
    } catch (error) {
      if (savepoint) await backend.rollbackToSavepoint?.(level);
      throw error;
    }
  };

  const start = async () => {
    try {
      Abort.throwIfAborted(options);
      if (options?.parent) {
        if (!options.allowNestedTransactions)
          throw nestedTransactionNotAllowed();
        await options.parent.begin();
      }
      const started = transactions.root;
      if (started && !started.allowNestedTransactions)
        throw nestedTransactionNotAllowed();
      if (hasSavepoints() && options?.parent?.isInnermost() === false)
        throw nestedTransactionAlreadyOpen();

      nesting.increment();
      level = nesting.level;
      try {
        await (started
          ? keepRunning(beginNested(started), started.running)
          : beginRoot());
      } catch (error) {
        nesting.decrement();
        throw error;
      }
    } catch (error) {
      beginFailed = true;
      finish('failed');
      throw error;
    }
  };

  const begin = async () => {
    ensureNotCompleted('begin');
    state = 'active';
    await (beginning ??= start());
  };

  const runQuery = async <Result>(
    query: () => Promise<Result>,
  ): Promise<Result> => {
    if (isOver()) throw transactionAlreadyCompleted();
    const result = begin().then(() => {
      root?.openSavepoints.forEach((open) => {
        if (open.level > level) open.includesOtherQueries = true;
      });
      return query();
    });
    return keepRunning(result, running, transactions.root?.running ?? running);
  };

  const endRoot = async (operation: 'commit' | 'rollback', error?: unknown) => {
    root!.isOver = true;
    if (running.size > 0) await Promise.allSettled(running);
    const { commitRefusal } = root!;
    nesting.reset();
    transactions.root = undefined;
    try {
      if (operation === 'commit' && commitRefusal) {
        await backend.rollback(commitRefusal);
        throw commitRefusal;
      }
      await backend[operation](error);
      finish('completed');
    } catch (endError) {
      finish('failed');
      throw endError;
    }
  };

  const rollbackNested = async (error: unknown) => {
    if (!savepoint) root!.commitRefusal ??= rolledBackWithoutSavepoints(error);
    else if (savepoint.includesOtherQueries)
      root!.commitRefusal ??= otherQueriesRolledBack(error);
    if (savepoint) await backend.rollbackToSavepoint?.(level);
  };

  const endNested = async (
    operation: 'commit' | 'rollback',
    error?: unknown,
  ) => {
    if (running.size > 0) await Promise.allSettled(running);
    try {
      await backend.restoreNestedTimeouts?.();
      if (operation === 'rollback') await rollbackNested(error);
      else if (savepoint) await backend.releaseSavepoint?.(level);
      nesting.decrement();
      finish('completed');
    } catch (endError) {
      await rollbackNested(endError).catch((error: unknown) => {
        root!.commitRefusal ??= otherQueriesRolledBack(error);
      });
      nesting.decrement();
      finish('failed');
      throw endError;
    }
  };

  const end = async (operation: 'commit' | 'rollback', error?: unknown) => {
    if (!beginning) {
      finish('completed');
      return;
    }
    state = 'ending';
    await beginning;
    if (level === 1) return endRoot(operation, error);
    if (root!.isOver) throw transactionCompleted(operation);
    await keepRunning(endNested(operation, error), root!.running);
  };

  const rollback = async (error?: unknown) => {
    if (state === 'failed') return;
    ensureNotCompleted('roll back');
    try {
      await end('rollback', error);
    } catch (rollbackError) {
      if (!beginFailed) throw rollbackError;
    }
  };

  const commit = async () => {
    ensureNotCompleted('commit');
    try {
      Abort.throwIfAborted(options);
    } catch (error) {
      await rollback(error).catch(() => {});
      if (isCompleted()) state = 'failed';
      throw error;
    }
    await end('commit');
  };

  return {
    begin,
    commit,
    rollback,
    isCompleted,
    isInnermost,
    execute: sqlExecutorRunBy((query) =>
      runQuery(() => query(backend.execute)),
    ),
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

export const withTransactionFrom =
  <
    TransactionType extends TransactionLifecycle & {
      _transactionOptions: AbortOptions;
    },
    TransactionOptionsType,
  >(
    createTransaction: (options?: TransactionOptionsType) => TransactionType,
  ) =>
  async <Result = never>(
    handle: (
      transaction: TransactionType,
      context: AbortContext,
    ) => Promise<TransactionResult<Result> | Result>,
    options?: TransactionOptionsType,
  ): Promise<Result> => {
    const transaction = createTransaction(options);
    return executeInTransaction(transaction, handle, {
      abort: Abort.from(transaction._transactionOptions),
    });
  };

export type DbClientTransactionContext<
  DbClient,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts>,
> = {
  getClient: () => Promise<DbClient>;
  options: TransactionOptionsType;
  nestedTimeouts?: TransactionOptionsType['timeouts'];
  parent?: ParentTransaction | undefined;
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

  const transaction = (perCallOptions?: TransactionOptionsType) => {
    const options = resolveOptions(perCallOptions);
    Abort.throwIfAborted(options);

    let client: ReturnType<typeof connect> | undefined;
    return initTransaction({
      getClient: () => (client ??= connect({ abort: Abort.from(options) })),
      options,
      nestedTimeouts: perCallOptions?.timeouts,
      transactions,
    });
  };

  return { transaction, withTransaction: withTransactionFrom(transaction) };
};

export const transactionOnAcquiredConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  driverType: ConnectionType['driverType'],
  acquire: (context: AbortContext) => Promise<ConnectionType>,
  options?: InferTransactionOptionsFromConnection<ConnectionType>,
): InferTransactionFromConnection<ConnectionType> =>
  transactionOnceOpened<ConnectionType>(
    driverType,
    async (context) => {
      const connection = await acquire(context);
      const { close } = connection;
      try {
        return {
          connection,
          transaction: connection.transaction(options),
          close,
        };
      } catch (error) {
        await close();
        throw error;
      }
    },
    options,
  );

type OpenedTransaction<ConnectionType extends AnyConnection> = {
  connection: ConnectionType;
  transaction: InferTransactionFromConnection<ConnectionType>;
  close: () => Promise<void>;
};

const transactionOnceOpened = <ConnectionType extends AnyConnection>(
  driverType: ConnectionType['driverType'],
  openTransaction: (
    context: AbortContext,
  ) => Promise<OpenedTransaction<ConnectionType>>,
  options?: InferTransactionOptionsFromConnection<ConnectionType>,
): InferTransactionFromConnection<ConnectionType> => {
  Abort.throwIfAborted(options);

  let opening: Promise<OpenedTransaction<ConnectionType>> | undefined;
  let opened: OpenedTransaction<ConnectionType> | undefined;
  let closing: Promise<void> | undefined;
  let isOver = false;

  const open = async () => {
    if (isOver) throw transactionAlreadyCompleted();
    return (opening ??= openTransaction({ abort: Abort.from(options) }).then(
      (result) => (opened = result),
      (error) => {
        isOver = true;
        throw error;
      },
    ));
  };

  const closeWhenCompleted = async () => {
    if (opened?.transaction.isCompleted()) await (closing ??= opened.close());
  };

  const run = async <Result>(
    operation: (
      transaction: InferTransactionFromConnection<ConnectionType>,
    ) => Promise<Result>,
  ): Promise<Result> => {
    const { transaction } = await open();
    try {
      return await operation(transaction);
    } finally {
      await closeWhenCompleted();
    }
  };

  const nested = (
    nestedOptions?: InferTransactionOptionsFromConnection<ConnectionType>,
  ) =>
    transactionOnceOpened<ConnectionType>(
      driverType,
      async () => {
        const parent = await open();
        return {
          connection: parent.connection,
          transaction: parent.transaction.transaction(nestedOptions),
          close: closeWhenCompleted,
        };
      },
      nestedOptions,
    );

  const transaction: DatabaseTransaction<ConnectionType> = {
    driverType,
    get connection() {
      if (!opened)
        throw new InvalidOperationError(
          'Transaction not started - call begin() first',
        );
      return opened.connection;
    },
    begin: () => run(({ begin }) => begin()),
    commit: async () => {
      if (opening) return run(({ commit }) => commit());
      if (isOver) throw transactionCompleted('commit');
      isOver = true;
    },
    rollback: async (error) => {
      if (opening) {
        try {
          await run(({ rollback }) => rollback(error));
        } catch (rollbackError) {
          if (opened) throw rollbackError;
        }
        return;
      }
      if (isOver) throw transactionCompleted('roll back');
      isOver = true;
    },
    isCompleted: () => isOver || !!opened?.transaction.isCompleted(),
    execute: sqlExecutorRunBy((query) => run(({ execute }) => query(execute))),
    transaction: nested,
    withTransaction: withTransactionFrom(nested),
    _transactionOptions: { ...options },
  };

  return transaction;
};
