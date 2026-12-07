import {
  setSQLiteTimeouts,
  type SQLiteTimeouts,
} from '../connections/timeouts';
import type { SQLTimeouts } from '../../../../core';
import type {
  InferTransactionFromConnection,
  JSONSerializer,
} from '../../../../core';
import {
  databaseTransaction,
  tracer,
  executeInNestedTransaction,
  SQL,
  sqlExecutor,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type DbClientTransactionContext,
  type InferDbClientFromConnection,
  type InferTimeoutsFromConnection,
} from '../../../../core';
import { sqliteSQLExecutor } from '../../core/execute';
import type {
  AnySQLiteConnection,
  SQLiteClientOrPoolClient,
} from '../connections';

export type SQLiteTransaction<
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  TransactionOptions extends SQLiteTransactionOptions<SQLTimeouts> =
    SQLiteTransactionOptions,
> = DatabaseTransaction<ConnectionType, TransactionOptions>;

export type SQLiteTransactionMode = 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE';

export type SQLiteTransactionOptions<
  Timeouts extends SQLTimeouts = SQLiteTimeouts,
> = DatabaseTransactionOptions<Timeouts> & {
  mode?: SQLiteTransactionMode;
  useSavepoints?: boolean;
};

export const sqliteTransaction =
  <ConnectionType extends AnySQLiteConnection = AnySQLiteConnection>(
    driverType: ConnectionType['driverType'],
    connection: () => ConnectionType,
    serializer: JSONSerializer,
  ) =>
  (
    context: DbClientTransactionContext<
      InferDbClientFromConnection<ConnectionType>,
      SQLiteTransactionOptions<SQLiteTimeouts>
    >,
  ): InferTransactionFromConnection<ConnectionType> => {
    const { client: getClient, onTransactionFinished, options } = context;
    const allowNestedTransactions = options.allowNestedTransactions ?? false;
    const useSavepoints = options.useSavepoints ?? false;

    let restoreTimeouts: (() => Promise<void>) | undefined;
    const restoreConfiguredTimeouts = async (suppressErrors = false) => {
      const restore = restoreTimeouts;
      restoreTimeouts = undefined;
      try {
        await restore?.();
      } catch (error) {
        if (!suppressErrors) throw error;
        tracer.warn('db:sql:timeouts:restore:error', { error });
      }
    };
    const tx = databaseTransaction(
      {
        begin: async () => {
          const client = (await getClient) as SQLiteClientOrPoolClient;
          if (
            Object.values(options.timeouts ?? {}).some(
              (value) => value !== undefined,
            )
          )
            restoreTimeouts = await setSQLiteTimeouts(
              client,
              options.timeouts!,
            );
          const mode = options.mode ?? 'IMMEDIATE';
          try {
            await client.command(SQL`BEGIN ${SQL.plain(mode)} TRANSACTION`);
          } catch (error) {
            await restoreConfiguredTimeouts(true);
            throw error;
          }
        },
        commit: async () => {
          const client = (await getClient) as SQLiteClientOrPoolClient;
          try {
            await client.command(SQL`COMMIT`);
          } catch (error) {
            await restoreConfiguredTimeouts(true);
            throw error;
          }
          await restoreConfiguredTimeouts();
        },
        rollback: async () => {
          const client = (await getClient) as SQLiteClientOrPoolClient;
          try {
            await client.command(SQL`ROLLBACK`);
          } catch (error) {
            await restoreConfiguredTimeouts(true);
            throw error;
          }
          await restoreConfiguredTimeouts();
        },
        savepoint: async (level) => {
          const client = (await getClient) as SQLiteClientOrPoolClient;
          await client.command(
            SQL`SAVEPOINT transaction${SQL.plain(level.toString())}`,
          );
        },
        releaseSavepoint: async (level) => {
          const client = (await getClient) as SQLiteClientOrPoolClient;
          await client.command(
            SQL`RELEASE transaction${SQL.plain(level.toString())}`,
          );
        },
        rollbackToSavepoint: async (level) => {
          const client = (await getClient) as SQLiteClientOrPoolClient;
          await client.command(
            SQL`ROLLBACK TO transaction${SQL.plain(level.toString())}`,
          );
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
      SQLiteTransactionOptions<SQLiteTimeouts>
    > = {
      connection: connection(),
      driverType,
      begin: tx.begin,
      commit: tx.commit,
      rollback: tx.rollback,
      execute: sqlExecutor(
        sqliteSQLExecutor<
          ConnectionType['driverType'],
          InferTimeoutsFromConnection<ConnectionType>
        >(driverType, serializer),
        {
          connect: () => getClient,
        },
      ),
      withTransaction: (handle, options) =>
        executeInNestedTransaction(
          transaction,
          async (nested, nestedContext) => {
            const restore = options?.timeouts
              ? await setSQLiteTimeouts(await getClient, options.timeouts)
              : undefined;
            let result: Awaited<ReturnType<typeof handle>>;
            try {
              result = await handle(nested, nestedContext);
            } catch (error) {
              try {
                await restore?.();
              } catch (restoreError) {
                tracer.warn('db:sql:timeouts:restore:error', {
                  error: restoreError,
                });
              }
              throw error;
            }
            await restore?.();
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
