import {
  databaseTransaction,
  tracer,
  executeInNestedTransaction,
  SQL,
  sqlExecutor,
  type AnyConnection,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type DbClientTransactionContext,
  type JSONSerializer,
  type InferTransactionFromConnection,
} from '../../../../core';
import { isPgNativePool, pgSQLExecutor } from '../execute';
import {
  restoreTimeoutsSQL,
  setTimeouts,
  restoreTimeouts,
} from '../execute/timeouts';
import {
  PgDriverType,
  type PgConnection,
  type PgTimeouts,
  type PgClientOrPoolClient,
  type PgPoolOrClient,
  type PgPoolClient,
} from './connection';

export type PgTransaction = DatabaseTransaction<
  PgConnection,
  PgTransactionOptions
>;

export type PgIsolationLevel =
  'READ UNCOMMITTED' | 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export type PgTransactionOptions = DatabaseTransactionOptions<PgTimeouts> & {
  isolationLevel?: PgIsolationLevel;
  useSavepoints?: boolean;
  lockTimeoutMS?: number | undefined;
};

const beginSQL = (options: PgTransactionOptions): SQL =>
  SQL.merge([
    SQL`BEGIN`,
    options.isolationLevel
      ? SQL`ISOLATION LEVEL ${SQL.plain(options.isolationLevel)}`
      : SQL.EMPTY,
    options.readonly ? SQL`READ ONLY` : SQL.EMPTY,
  ]);

export const pgTransaction =
  <ConnectionType extends AnyConnection = AnyConnection>(
    connection: () => ConnectionType,
    serializer: JSONSerializer,
    onTimeoutRestoreError?: (error: unknown) => void,
  ) =>
  <DbClient extends PgPoolOrClient = PgPoolOrClient>(
    context: DbClientTransactionContext<DbClient, PgTransactionOptions>,
  ): InferTransactionFromConnection<ConnectionType> => {
    const { options } = context;
    let leasedClient: PgPoolClient | undefined;
    const getClient: Promise<PgClientOrPoolClient> = context.client.then(
      async (client) => {
        const source: PgPoolOrClient = client;
        if (!isPgNativePool(source)) return source;
        leasedClient = await source.connect();
        return leasedClient;
      },
    );
    let timeoutRestoreFailed = false;
    const recordTimeoutRestoreError = (error: unknown) => {
      timeoutRestoreFailed = true;
      onTimeoutRestoreError?.(error);
    };
    const onTransactionFinished = () => {
      leasedClient?.release(timeoutRestoreFailed ? true : undefined);
      leasedClient = undefined;
      context.onTransactionFinished();
    };
    const allowNestedTransactions = options.allowNestedTransactions ?? false;
    const useSavepoints = options.useSavepoints ?? false;
    let previousTimeouts: Awaited<ReturnType<typeof setTimeouts>>;
    const restoreConfiguredTimeouts = async (suppressErrors = false) => {
      if (previousTimeouts === undefined) return;
      const previous = previousTimeouts;
      previousTimeouts = undefined;
      try {
        await restoreTimeouts(
          await getClient,
          previous,
          serializer,
          recordTimeoutRestoreError,
        );
      } catch (error) {
        if (!suppressErrors) throw error;
        tracer.warn('db:sql:timeouts:restore:error', { error });
      }
    };
    const execute = sqlExecutor(
      pgSQLExecutor({
        serializer,
        onTimeoutRestoreError: recordTimeoutRestoreError,
      }),
      {
        connect: () => getClient,
      },
    );

    const tx = databaseTransaction(
      {
        begin: async () => {
          // Wait for the client so closing the connection after a rejected begin releases it.
          const client = await getClient;
          const local = options.timeouts === undefined;
          previousTimeouts = await setTimeouts(
            client,
            {
              timeoutMS: options.statementTimeoutMS,
              lockTimeoutMS: options.lockTimeoutMS,
              timeouts: options.timeouts,
            },
            serializer,
            local ? 'transaction' : 'session',
            local ? beginSQL(options) : undefined,
          );
          try {
            if (!previousTimeouts?.local)
              await execute.command(beginSQL(options));
          } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            await restoreConfiguredTimeouts(true);
            throw error;
          }
        },
        commit: async () => {
          try {
            await execute.command(
              previousTimeouts?.local
                ? SQL.merge(
                    [SQL`COMMIT`, restoreTimeoutsSQL(previousTimeouts, false)],
                    '; ',
                  )
                : SQL`COMMIT`,
            );
            if (previousTimeouts?.local) previousTimeouts = undefined;
          } catch (error) {
            await restoreConfiguredTimeouts(true);
            throw error;
          }
          await restoreConfiguredTimeouts();
        },
        rollback: async () => {
          const client = await getClient;
          try {
            await client.query('ROLLBACK');
            if (previousTimeouts?.local) previousTimeouts = undefined;
          } catch (error) {
            await restoreConfiguredTimeouts(true);
            throw error;
          }
          await restoreConfiguredTimeouts();
        },
        savepoint: async (level) => {
          const client = await getClient;
          await client.query(`SAVEPOINT pg_savepoint_${level}`);
        },
        releaseSavepoint: async (level) => {
          const client = await getClient;
          await client.query(`RELEASE SAVEPOINT pg_savepoint_${level}`);
        },
        rollbackToSavepoint: async (level) => {
          const client = await getClient;
          await client.query(`ROLLBACK TO SAVEPOINT pg_savepoint_${level}`);
        },
      },
      {
        abort: options.abort,
        allowNestedTransactions,
        onTransactionFinished,
        useSavepoints,
      },
    );

    const transaction: DatabaseTransaction<
      ConnectionType,
      PgTransactionOptions
    > = {
      connection: connection(),
      driverType: PgDriverType,
      begin: tx.begin,
      commit: tx.commit,
      rollback: tx.rollback,
      execute,
      withTransaction: (handle, options) =>
        executeInNestedTransaction(
          transaction,
          async (nested, nestedContext) => {
            const client = await getClient;
            const previous = await setTimeouts(
              client,
              { timeouts: options?.timeouts },
              serializer,
            );
            let result: Awaited<ReturnType<typeof handle>>;
            try {
              result = await handle(nested, nestedContext);
            } catch (error) {
              try {
                await restoreTimeouts(
                  client,
                  previous,
                  serializer,
                  recordTimeoutRestoreError,
                );
              } catch (restoreError) {
                tracer.warn('db:sql:timeouts:restore:error', {
                  error: restoreError,
                });
              }
              throw error;
            }
            await restoreTimeouts(
              client,
              previous,
              serializer,
              recordTimeoutRestoreError,
            );
            return result;
          },
          options,
        ),
      _transactionOptions: {
        ...options,
        allowNestedTransactions,
      },
    };

    return transaction as InferTransactionFromConnection<ConnectionType>;
  };
