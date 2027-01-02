import type pg from 'pg';
import {
  DataError,
  InvalidOperationError,
  SQL,
  sqlExecutor,
  tracer,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type DbClientTransactionContext,
  type OutermostDatabaseTransaction,
  type JSONSerializer,
} from '../../../../core';
import { mapPostgresError } from '../../core/errors/errorMapper';
import { pgFormatter } from '../../core/sql/formatter';
import { isPgNativePool, pgSQLExecutor } from '../execute';
import {
  restoreTimeouts,
  restoreTimeoutsSQL,
  setTimeouts,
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

const pgIsolationLevels: readonly string[] = [
  'READ UNCOMMITTED',
  'READ COMMITTED',
  'REPEATABLE READ',
  'SERIALIZABLE',
] satisfies PgIsolationLevel[];

const beginSQL = (options: PgTransactionOptions): SQL => {
  if (
    options.isolationLevel !== undefined &&
    !pgIsolationLevels.includes(options.isolationLevel)
  )
    throw new DataError(
      `Unknown PostgreSQL isolation level: ${options.isolationLevel}`,
    );
  return SQL.merge([
    SQL`BEGIN`,
    options.isolationLevel
      ? SQL`ISOLATION LEVEL ${SQL.plain(options.isolationLevel)}`
      : SQL.EMPTY,
    options.readonly ? SQL`READ ONLY` : SQL.EMPTY,
  ]);
};

const commitSQL = (
  previousTimeouts: Awaited<ReturnType<typeof setTimeouts>>,
): SQL =>
  previousTimeouts === undefined
    ? SQL`COMMIT`
    : SQL.merge(
        [SQL`COMMIT`, restoreTimeoutsSQL(previousTimeouts, false)],
        '; ',
      );

const executeCommit = async (
  client: PgClientOrPoolClient,
  query: string,
): Promise<string | undefined> => {
  try {
    const result: pg.QueryResult | pg.QueryResult[] = await client.query(query);
    return [result].flat()[0]?.command;
  } catch (error) {
    tracer.error('db:sql:batch_command:execute:error', { error });
    throw mapPostgresError(error);
  }
};

export const pgTransaction =
  <ConnectionType extends PgConnection = PgConnection>(
    connection: () => ConnectionType,
    serializer: JSONSerializer,
    onTimeoutRestoreError?: (error: unknown) => void,
  ) =>
  ({
    getClient: getSource,
    options,
  }: DbClientTransactionContext<
    PgPoolOrClient,
    PgTransactionOptions
  >): OutermostDatabaseTransaction<ConnectionType, PgTransactionOptions> => {
    let previousTimeouts: Awaited<ReturnType<typeof setTimeouts>>;
    let leasedClient: PgPoolClient | undefined;
    let timeoutRestoreFailed = false;
    const getClient = async (): Promise<PgClientOrPoolClient> => {
      const source = await getSource();
      if (!isPgNativePool(source)) return source;
      leasedClient ??= await source.connect();
      return leasedClient;
    };
    const recordTimeoutRestoreError = (error: unknown) => {
      timeoutRestoreFailed = true;
      onTimeoutRestoreError?.(error);
    };
    const executor = pgSQLExecutor({
      serializer,
      onTimeoutRestoreError: recordTimeoutRestoreError,
    });

    const releaseClient = () => {
      leasedClient?.release(timeoutRestoreFailed ? true : undefined);
      leasedClient = undefined;
    };

    return {
      driverType: PgDriverType,
      connection: connection(),
      execute: sqlExecutor(executor, { connect: getClient }),
      begin: async () => {
        // Wait for the client so closing the connection after a rejected begin releases it.
        const client = await getClient();
        try {
          previousTimeouts = await setTimeouts(
            client,
            {
              timeoutMS: options.statementTimeoutMS,
              lockTimeoutMS: options.lockTimeoutMS,
              timeouts: options.timeouts,
            },
            serializer,
            'transaction',
            beginSQL(options),
          );
          if (previousTimeouts === undefined)
            await executor.command(client, beginSQL(options));
        } catch (error) {
          releaseClient();
          throw error;
        }
      },
      commit: async () => {
        const client = await getClient();
        const sql = commitSQL(previousTimeouts);
        const { query } = pgFormatter.format(sql, { serializer });
        tracer.info('db:sql:command', {
          query,
          params: [],
          debugSQL: pgFormatter.describe(sql, { serializer }),
        });

        try {
          if ((await executeCommit(client, query)) === 'ROLLBACK')
            throw new InvalidOperationError(
              'Transaction was rolled back because a statement in it failed. Let the error leave the transaction, or run the statement in a nested transaction with savepoints',
            );
        } finally {
          releaseClient();
        }
      },
      rollback: async () => {
        const client = await getClient();
        try {
          await client.query('ROLLBACK');
        } finally {
          releaseClient();
        }
      },
      savepoint: async (level) => {
        const client = await getClient();
        await client.query(`SAVEPOINT pg_savepoint_${level}`);
      },
      releaseSavepoint: async (level) => {
        const client = await getClient();
        await client.query(`RELEASE SAVEPOINT pg_savepoint_${level}`);
      },
      rollbackToSavepoint: async (level) => {
        const client = await getClient();
        await client.query(`ROLLBACK TO SAVEPOINT pg_savepoint_${level}`);
      },
      setTimeouts: async (timeouts) => {
        const client = await getClient();
        const previous = await setTimeouts(client, { timeouts }, serializer);
        return () =>
          restoreTimeouts(
            client,
            previous,
            serializer,
            recordTimeoutRestoreError,
          );
      },
    };
  };
