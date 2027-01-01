import { InvalidOperationError } from '../errors';
import {
  mergeSQLTimeouts,
  sqlExecutorInAmbientConnection,
  type SQLExecutorCapabilities,
  type SQLExplain,
  type SQLTimeouts,
  type WithSQLExecutor,
} from '../execute';
import {
  Abort,
  guardExclusiveAccess,
  type AbortContext,
  type AbortOptions,
} from '../taskProcessing';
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
          try {
            await backend.savepoint(counter.level);
          } catch (error) {
            counter.decrement();
            throw error;
          }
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

const poolTransaction = <ConnectionType extends AnyConnection>({
  driverType,
  options,
  transactionOptions,
  connect,
  close,
  connection: initialConnection,
  joinsConnection = false,
}: {
  driverType: ConnectionType['driverType'];
  options: InferTransactionOptionsFromConnection<ConnectionType> | undefined;
  transactionOptions: DatabaseTransactionOptions<SQLTimeouts>;
  connect: () => ConnectionType | Promise<ConnectionType>;
  close: (connection: ConnectionType) => void | Promise<void>;
  connection?: ConnectionType;
  joinsConnection?: boolean;
}): InferTransactionFromConnection<ConnectionType> => {
  type Transaction = InferTransactionFromConnection<ConnectionType>;

  let connection = initialConnection;
  let opened: Promise<Transaction> | undefined;
  let isFinished = false;
  let hasBegun = false;
  let hasEnded = false;
  let hasCommitFailed = false;

  const ensureNotEnded = (operation: string) => {
    if (hasEnded)
      throw new InvalidOperationError(
        `Cannot ${operation} a transaction that has already completed.`,
      );
  };

  const open = (): Promise<Transaction> =>
    (opened ??= (async () => {
      try {
        connection = await connect();
        return connection.transaction(options);
      } catch (error) {
        opened = undefined;
        throw error;
      }
    })());

  const inOrder = guardExclusiveAccess({
    maxQueueSize: Number.MAX_SAFE_INTEGER,
  });

  const releaseWhenFinished = async (run: () => Promise<void>) => {
    isFinished = false;
    try {
      await run();
    } finally {
      if (isFinished) {
        const transaction = opened;
        opened = undefined;
        if (transaction) {
          await transaction;
          await close(connection!);
        }
      }
    }
  };

  const end = (run: () => Promise<void>) =>
    releaseWhenFinished(async () => {
      try {
        await run();
        hasEnded = isFinished;
      } catch (error) {
        hasEnded = isFinished && hasBegun;
        throw error;
      }
    });

  const levels = databaseTransaction(
    {
      begin: async () => (await open()).begin(),
      commit: async () => (await open()).commit(),
      rollback: async (error) => (await open()).rollback(error),
      savepoint: async () => (await open()).begin(),
      releaseSavepoint: async () => (await open()).commit(),
      rollbackToSavepoint: async () => (await open()).rollback(),
    },
    {
      abort: transactionOptions.abort,
      allowNestedTransactions: true,
      useSavepoints: true,
      onTransactionFinished: () => {
        isFinished = true;
      },
    },
  );

  const tx: DatabaseTransaction<ConnectionType> = {
    driverType,
    get connection() {
      ensureNotEnded('use the connection of');
      if (!connection)
        throw new InvalidOperationError(
          'Transaction not started - call begin() first',
        );
      return connection;
    },
    execute: sqlExecutorInAmbientConnection<ConnectionType>({
      driverType,
      connection: () =>
        inOrder.execute(async () => {
          if (hasEnded)
            throw new InvalidOperationError(
              'Transaction has already completed.',
            );
          return joinsConnection && !opened ? connection! : open();
        }),
    }),
    begin: () =>
      inOrder.execute(async () => {
        ensureNotEnded('begin');
        await releaseWhenFinished(levels.begin);
        hasBegun = true;
        hasCommitFailed = false;
      }),
    commit: () =>
      inOrder.execute(async () => {
        ensureNotEnded('commit');
        if (!opened) throw new InvalidOperationError('Transaction not started');
        try {
          await end(levels.commit);
        } catch (error) {
          hasCommitFailed = isFinished;
          throw error;
        }
      }),
    rollback: (error) =>
      inOrder.execute(async () => {
        if (hasBegun && hasCommitFailed) return;
        ensureNotEnded('roll back');
        if (hasCommitFailed)
          throw new InvalidOperationError(
            'Cannot roll back a transaction that has not been started.',
          );
        if (!opened) return;
        await end(() => levels.rollback(error));
      }),
    withTransaction: async <Result>(
      handle: (
        transaction: DatabaseTransaction<ConnectionType>,
        context: AbortContext,
      ) => Promise<TransactionResult<Result> | Result>,
      nestedOptions?: DatabaseTransactionOptions<SQLTimeouts>,
    ): Promise<Result> =>
      executeInNestedTransaction(
        tx,
        nestedOptions?.timeouts === undefined
          ? handle
          : async (_, context) => {
              let result: TransactionResult<Result> | Result;
              await (
                await open()
              ).withTransaction(async () => {
                result = await handle(tx, context);
                return result;
              }, nestedOptions);
              return result!;
            },
        nestedOptions,
      ),
    _transactionOptions: transactionOptions,
  };

  return tx;
};

const withTransactionOf = <ConnectionType extends AnyConnection>(
  connection: ConnectionType,
): WithDatabaseTransactionFactory<ConnectionType>['withTransaction'] =>
  connection.withTransaction as WithDatabaseTransactionFactory<ConnectionType>['withTransaction'];

export const transactionFactoryWithNewConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  connect: (context: AbortContext) => ConnectionType,
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    const connectNew = () => connect({ abort: Abort.from(options) });
    const first = connectNew();
    let next: ConnectionType | undefined = first;

    return poolTransaction<ConnectionType>({
      driverType: first.driverType,
      options,
      transactionOptions: {
        ...first._connectionOptions.transactionOptions,
        ...options,
      },
      connection: first,
      connect: () => {
        const connection = next ?? connectNew();
        next = undefined;
        return connection;
      },
      close: (connection) => connection.close(),
    });
  },
  withTransaction: (handle, options) => {
    const abortRejection = Abort.rejectIfAborted(options);
    if (abortRejection) return abortRejection;

    const connection = connect({ abort: Abort.from(options) });
    return wrapInConnectionClosure(connection, () =>
      withTransactionOf(connection)(handle, options),
    );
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

    return poolTransaction<ConnectionType>({
      driverType: connection.driverType,
      options,
      transactionOptions: {
        ...connection._connectionOptions.transactionOptions,
        ...options,
      },
      connection,
      connect: () => connection,
      close: () => {},
      joinsConnection: true,
    });
  },
  withTransaction: (handle, options) => {
    const abortRejection = Abort.rejectIfAborted(options);
    if (abortRejection) return abortRejection;

    return withTransactionOf(connect({ abort: Abort.from(options) }))(
      handle,
      options,
    );
  },
});

export const transactionFactoryWithAsyncAmbientConnection = <
  ConnectionType extends AnyConnection = AnyConnection,
>(
  driverType: ConnectionType['driverType'],
  connect: (context: AbortContext) => Promise<ConnectionType>,
  close: (connection: ConnectionType) => void | Promise<void> = () => {},
): WithDatabaseTransactionFactory<ConnectionType> => ({
  transaction: (options) => {
    Abort.throwIfAborted(options);

    return poolTransaction<ConnectionType>({
      driverType,
      options,
      transactionOptions: { ...options },
      connect: () => connect({ abort: Abort.from(options) }),
      close,
    });
  },
  withTransaction: async (handle, options) => {
    Abort.throwIfAborted(options);

    const connection = await connect({ abort: Abort.from(options) });
    try {
      return await withTransactionOf(connection)(handle, options);
    } finally {
      await close(connection);
    }
  },
});
