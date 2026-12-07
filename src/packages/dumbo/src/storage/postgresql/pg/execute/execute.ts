import pg from 'pg';
import type { JSONSerializer, SQL } from '../../../../core';
import {
  BatchCommandNoChangesError,
  mapSQLQueryResult,
  tracer,
  type BatchSQLCommandOptions,
  type DbSQLExecutor,
  type QueryResult,
  type QueryResultRow,
  type SQLQueryOptions,
} from '../../../../core';
import { pgFormatter } from '../../core';
import { mapPostgresError } from '../../core/errors/errorMapper';
import {
  PgDriverType,
  type PgClientOrPoolClient,
  type PgTimeouts,
} from '../connections';
import { restoreTimeouts, setTimeouts } from './timeouts';

export const isPgNativePool = (
  poolOrClient: unknown,
): poolOrClient is pg.Pool => {
  return poolOrClient instanceof pg.Pool;
};

export const isPgClient = (poolOrClient: unknown): poolOrClient is pg.Client =>
  poolOrClient instanceof pg.Client;

export const isPgPoolClient = (
  poolOrClient: pg.Pool | pg.PoolClient | pg.Client,
): poolOrClient is pg.PoolClient =>
  'release' in poolOrClient && typeof poolOrClient.release === 'function';

export const pgExecute = async <Result = void>(
  poolOrClient: pg.Pool | pg.PoolClient | pg.Client,
  handle: (client: pg.PoolClient | pg.Client) => Promise<Result>,
) => {
  let client: pg.PoolClient | pg.Client;
  try {
    client = isPgNativePool(poolOrClient)
      ? await poolOrClient.connect()
      : poolOrClient;
  } catch (error) {
    throw mapPostgresError(error);
  }

  try {
    return await handle(client);
  } finally {
    // release only if client wasn't injected externally
    if (isPgNativePool(poolOrClient) && isPgPoolClient(client))
      client.release();
  }
};

export type PgSQLExecutor = DbSQLExecutor<
  PgDriverType,
  PgClientOrPoolClient,
  PgTimeouts
>;

export const pgSQLExecutor = ({
  serializer,
  onTimeoutRestoreError,
}: {
  serializer: JSONSerializer;
  onTimeoutRestoreError?: (error: unknown) => void;
}): PgSQLExecutor => {
  async function executeBatch<Result extends QueryResultRow = QueryResultRow>(
    client: PgClientOrPoolClient,
    sqls: SQL[],
    kind: 'query' | 'command',
    options?: BatchSQLCommandOptions<PgTimeouts>,
  ): Promise<QueryResult<Result>[]> {
    const results: QueryResult<Result>[] = Array<QueryResult<Result>>(
      sqls.length,
    );

    const previous = await setTimeouts(client, options, serializer);
    try {
      //TODO: make it smarter at some point
      for (let i = 0; i < sqls.length; i++) {
        const { query, params } = pgFormatter.format(sqls[i]!, {
          serializer,
        });
        tracer.info(kind === 'query' ? 'db:sql:query' : 'db:sql:command', {
          query,
          params,
          debugSQL: pgFormatter.describe(sqls[i]!, { serializer }),
        });
        try {
          let result =
            params.length > 0
              ? await client.query<Result>(query, params)
              : await client.query<Result>(query);
          if (Array.isArray(result))
            result = result[result.length - 1] as pg.QueryResult<Result>;

          if (options?.mapping) {
            result = {
              ...result,
              rows: result.rows.map((row) =>
                mapSQLQueryResult(row, options.mapping!),
              ),
            };
          }

          results[i] = { rowCount: result.rowCount, rows: result.rows };

          if (
            kind === 'command' &&
            options?.assertChanges &&
            (results[i]!.rowCount ?? 0) === 0
          ) {
            throw new BatchCommandNoChangesError(i);
          }
        } catch (error) {
          tracer.error(
            kind === 'query'
              ? 'db:sql:batch_query:execute:error'
              : 'db:sql:batch_command:execute:error',
            { error },
          );
          throw mapPostgresError(error);
        }
      }
    } catch (error) {
      try {
        await restoreTimeouts(
          client,
          previous,
          serializer,
          onTimeoutRestoreError,
        );
      } catch (restoreError) {
        tracer.warn('db:sql:timeouts:restore:error', { error: restoreError });
      }
      throw error;
    }
    await restoreTimeouts(client, previous, serializer, onTimeoutRestoreError);
    return results;
  }

  return {
    driverType: PgDriverType,
    query: async <Result extends QueryResultRow = QueryResultRow>(
      client: PgClientOrPoolClient,
      sql: SQL,
      options: SQLQueryOptions<PgTimeouts> | undefined,
    ) => {
      const results = await executeBatch<Result>(
        client,
        [sql],
        'query',
        options,
      );
      return results[0]!;
    },
    batchQuery: <Result extends QueryResultRow = QueryResultRow>(
      client: PgClientOrPoolClient,
      sqls: SQL[],
      options: SQLQueryOptions<PgTimeouts> | undefined,
    ) => executeBatch<Result>(client, sqls, 'query', options),
    command: async <Result extends QueryResultRow = QueryResultRow>(
      client: PgClientOrPoolClient,
      sql: SQL,
      options: BatchSQLCommandOptions<PgTimeouts> | undefined,
    ) => {
      const results = await executeBatch<Result>(
        client,
        [sql],
        'command',
        options,
      );
      return results[0]!;
    },
    batchCommand: <Result extends QueryResultRow = QueryResultRow>(
      client: PgClientOrPoolClient,
      sqls: SQL[],
      options: BatchSQLCommandOptions<PgTimeouts> | undefined,
    ) => executeBatch<Result>(client, sqls, 'command', options),
    formatter: pgFormatter,
  };
};
