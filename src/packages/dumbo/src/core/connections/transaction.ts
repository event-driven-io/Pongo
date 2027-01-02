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

export type TransactionLifecycle = {
  begin: () => Promise<void>;
  commit: () => Promise<void>;
  rollback: (error?: unknown) => Promise<void>;
};

export interface DatabaseTransactionBackend<
  ConnectionType extends AnyConnection = AnyConnection,
>
  extends
    TransactionLifecycle,
    WithSQLExecutor<InferExecutorCapabilitiesFromConnection<ConnectionType>> {
  driverType: ConnectionType['driverType'];
  connection: ConnectionType;
  savepoint?: ((level: number) => Promise<void>) | undefined;
  releaseSavepoint?: ((level: number) => Promise<void>) | undefined;
  rollbackToSavepoint?: ((level: number) => Promise<void>) | undefined;
  setTimeouts?:
    | ((
        timeouts: InferTimeoutsFromConnection<ConnectionType>,
      ) => Promise<() => Promise<void>>)
    | undefined;
  onTransactionFinished?: (() => void) | undefined;
}

type NestedTransactionOptions = {
  allowNestedTransactions?: boolean | undefined;
  useSavepoints?: boolean | undefined;
};

const transactionAlreadyCompleted = (operation?: string) =>
  new InvalidOperationError(
    operation
      ? `Cannot ${operation} a transaction that has already completed.`
      : 'Transaction has already completed.',
  );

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

type Savepoint = { level: number; includesOtherStatements: boolean };

type OutermostTransaction<ConnectionType extends AnyConnection> = {
  begin: () => Promise<void>;
  hasEnded: () => boolean;
  running: Set<Promise<unknown>>;
  backend: DatabaseTransactionBackend<ConnectionType>;
  options: NestedTransactionOptions;
  savepoints: Savepoint[];
  commitError?: InvalidOperationError;
};

type ActiveTransaction<ConnectionType extends AnyConnection> = {
  outermost?: OutermostTransaction<ConnectionType> | undefined;
};

export const databaseTransaction = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  backend: DatabaseTransactionBackend<ConnectionType>,
  options: DatabaseTransactionOptions<SQLTimeouts> &
    NestedTransactionOptions = {},
  {
    active = {},
    timeouts,
    parent,
  }: {
    active?: ActiveTransaction<ConnectionType>;
    timeouts?: InferTimeoutsFromConnection<ConnectionType> | undefined;
    parent?: { begin: () => Promise<void>; level: () => number };
  } = {},
): DatabaseTransaction<ConnectionType> => {
  const running = new Set<Promise<unknown>>();
  let state: 'open' | 'ended' | 'failed' = 'open';
  let beginPromise: Promise<void> | null = null;
  let outermost: OutermostTransaction<ConnectionType> | undefined;
  let savepoint: Savepoint | undefined;
  let restoreTimeouts: (() => Promise<void>) | undefined;

  const level = () => savepoint?.level ?? 1;

  const hasEnded = () => state !== 'open' || !!outermost?.hasEnded();

  const execute = async <Result>(
    handle: () => Promise<Result>,
  ): Promise<Result> => {
    const result = handle();
    running.add(result);
    outermost?.running.add(result);
    try {
      return await result;
    } finally {
      running.delete(result);
      outermost?.running.delete(result);
    }
  };

  const openSavepoint = async ({
    backend,
    savepoints,
  }: OutermostTransaction<ConnectionType>) => {
    const innermostLevel = savepoints.at(-1)?.level ?? 1;
    if (parent && parent.level() !== innermostLevel)
      throw nestedTransactionAlreadyOpen();
    savepoint = { level: innermostLevel + 1, includesOtherStatements: false };
    savepoints.push(savepoint);
    await backend.savepoint?.(savepoint.level);
  };

  const closeSavepoint = ({
    savepoints,
  }: OutermostTransaction<ConnectionType>) => {
    if (savepoint) savepoints.splice(savepoints.indexOf(savepoint), 1);
  };

  const beginNested = async (started: OutermostTransaction<ConnectionType>) => {
    await started.begin();
    if (!started.options.allowNestedTransactions)
      throw nestedTransactionNotAllowed();
    if (!started.backend.setTimeouts) rejectSQLTimeouts(timeouts);
    try {
      if (started.options.useSavepoints && started.backend.savepoint)
        await openSavepoint(started);
      if (timeouts) {
        try {
          restoreTimeouts = await started.backend.setTimeouts?.(timeouts);
        } catch (error) {
          if (savepoint)
            await started.backend.rollbackToSavepoint?.(savepoint.level);
          throw error;
        }
      }
    } catch (error) {
      closeSavepoint(started);
      throw error;
    }
  };

  const rollbackNested = async (
    started: OutermostTransaction<ConnectionType>,
    cause: unknown,
  ) => {
    if (!savepoint) {
      started.commitError ??= rolledBackWithoutSavepoints(cause);
      return;
    }
    if (savepoint.includesOtherStatements)
      started.commitError ??= otherStatementsRolledBack(cause);
    await started.backend.rollbackToSavepoint?.(savepoint.level);
  };

  const endNested = async (
    started: OutermostTransaction<ConnectionType>,
    operation: 'commit' | 'rollback',
    error?: unknown,
  ) => {
    try {
      await restoreTimeouts?.();
      if (operation === 'rollback') await rollbackNested(started, error);
      else if (savepoint)
        await started.backend.releaseSavepoint?.(savepoint.level);
    } catch (endError) {
      await rollbackNested(started, endError).catch((rollbackError) => {
        started.commitError ??= otherStatementsRolledBack(rollbackError);
      });
      throw endError;
    } finally {
      closeSavepoint(started);
    }
  };

  const start = async () => {
    try {
      Abort.throwIfAborted(options);
      if (parent && !options.allowNestedTransactions)
        throw nestedTransactionNotAllowed();
      const parentBegin = parent?.begin();
      outermost = active.outermost;
      if (parentBegin) await parentBegin;
      if (!outermost) active.outermost = current;
      await (outermost ? beginNested(outermost) : backend.begin());
    } catch (error) {
      state = 'failed';
      if (active.outermost === current) {
        active.outermost = undefined;
        backend.onTransactionFinished?.();
      }
      throw error;
    }
  };

  const begin = async () => {
    if (hasEnded()) throw transactionAlreadyCompleted('begin');
    await (beginPromise ??= execute(start));
  };

  const endOutermost = async (
    operation: 'commit' | 'rollback',
    error?: unknown,
  ) => {
    const { commitError } = current;
    active.outermost = undefined;
    try {
      if (operation === 'commit' && commitError) {
        await backend.rollback(commitError);
        throw commitError;
      }
      await backend[operation](error);
    } finally {
      backend.onTransactionFinished?.();
    }
  };

  const end = async (operation: 'commit' | 'rollback', error?: unknown) => {
    state = 'ended';
    const unfinished = Promise.allSettled(running);
    try {
      await beginPromise;
    } catch (beginError) {
      if (operation === 'rollback') return;
      throw beginError;
    }
    try {
      await unfinished;
      await (outermost
        ? endNested(outermost, operation, error)
        : endOutermost(operation, error));
    } catch (endError) {
      state = 'failed';
      throw endError;
    }
  };

  const rollback = async (error?: unknown) => {
    if (state === 'failed') return;
    if (hasEnded()) throw transactionAlreadyCompleted('roll back');
    if (beginPromise) await execute(() => end('rollback', error));
    else state = 'ended';
  };

  const commit = async () => {
    if (hasEnded()) throw transactionAlreadyCompleted('commit');
    try {
      Abort.throwIfAborted(options);
    } catch (error) {
      await rollback(error).catch((rollbackError: unknown) =>
        tracer.warn('db:transaction:rollback:error', { error: rollbackError }),
      );
      state = 'failed';
      throw error;
    }
    if (beginPromise) await execute(() => end('commit'));
    else state = 'ended';
  };

  const current: OutermostTransaction<ConnectionType> = {
    begin,
    hasEnded,
    running,
    backend,
    options,
    savepoints: [],
  };

  const nestedTransaction = (
    nestedOptions?: DatabaseTransactionOptions<
      InferTimeoutsFromConnection<ConnectionType>
    >,
  ) =>
    databaseTransaction(
      backend,
      { ...options, ...nestedOptions },
      { active, timeouts: nestedOptions?.timeouts, parent: { begin, level } },
    );

  return {
    driverType: backend.driverType,
    connection: backend.connection,
    begin,
    commit,
    rollback,
    execute: sqlExecutorInConnection(async (handle) => {
      if (hasEnded()) throw transactionAlreadyCompleted();
      return execute(() =>
        begin().then(() => {
          const { backend, savepoints } = outermost ?? current;
          savepoints.forEach((open) => {
            if (open.level > level()) open.includesOtherStatements = true;
          });
          return handle(backend);
        }),
      );
    }),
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

export type DbClientTransactionContext<
  DbClient,
  TransactionOptionsType extends DatabaseTransactionOptions<SQLTimeouts>,
> = {
  getClient: () => Promise<DbClient>;
  options: TransactionOptionsType;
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
  ) => DatabaseTransactionBackend<ConnectionType>;
}): WithDatabaseTransactionFactory<ConnectionType> => {
  const active: ActiveTransaction<ConnectionType> = {};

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

    let clientPromise: ReturnType<typeof connect> | null = null;
    const backend = initTransaction({
      getClient: () =>
        (clientPromise ??= connect({ abort: Abort.from(options) })),
      options,
    });
    return databaseTransaction(backend, options, {
      active,
      timeouts: perCallOptions?.timeouts as
        InferTimeoutsFromConnection<ConnectionType> | undefined,
    }) as InferTransactionFromConnection<ConnectionType>;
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
    let transactionPromise: Promise<
      InferTransactionFromConnection<ConnectionType>
    > | null = null;
    let transaction: InferTransactionFromConnection<ConnectionType> | null =
      null;
    let completed = false;

    const open = () =>
      new Promise<InferTransactionFromConnection<ConnectionType>>(
        (resolve, reject) => {
          const acquisition = Abort.scope(Abort.from(options));
          closePromise = withConnection(
            async (connection) => {
              acquisition.dispose();
              const opened = connection.transaction(options);
              await opened.begin();
              transaction = opened;
              resolve(opened);
              await ended.promise;
            },
            { abort: acquisition },
          );
          closePromise.catch((error: Error) => {
            completed = true;
            reject(error);
          });
        },
      );

    const begin = (operation?: string) => {
      if (completed) throw transactionAlreadyCompleted(operation);
      return (transactionPromise ??= open());
    };

    const end = async (operation: 'commit' | 'rollback', error?: unknown) => {
      if (completed && !transactionPromise)
        throw transactionAlreadyCompleted(
          operation === 'commit' ? 'commit' : 'roll back',
        );
      const isFirst = !completed;
      completed = true;

      let opened: InferTransactionFromConnection<ConnectionType> | null;
      try {
        opened = await transactionPromise;
      } catch (beginError) {
        if (operation === 'rollback') return;
        throw beginError;
      }
      try {
        await opened?.[operation](error);
      } finally {
        if (isFirst) {
          ended.resolve();
          await closePromise;
        }
      }
    };

    const nested = (): WithDatabaseTransactionFactory<ConnectionType> =>
      transaction ??
      transactionFactoryWithConnection(driverType, async (handle) =>
        handle(await begin(), { abort: Abort.from(options) }),
      );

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
      begin: async () => {
        await begin('begin');
      },
      commit: () => end('commit'),
      rollback: (error) => end('rollback', error),
      execute: sqlExecutorInConnection(async (handle) => handle(await begin())),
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
