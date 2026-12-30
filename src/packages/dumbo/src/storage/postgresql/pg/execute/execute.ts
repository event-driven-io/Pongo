import pg from 'pg';
import type { JSONSerializer, SQL } from '../../../../core';
import {
  BatchCommandNoChangesError,
  inBatches,
  mapSQLQueryResult,
  mayHaveSeveralStatements,
  streamBatchSize,
  tracer,
  type BatchSQLCommandOptions,
  type DbSQLExecutor,
  type QueryResult,
  type QueryResultRow,
  type SQLExecutorCapabilities,
  type SQLQueryOptions,
} from '../../../../core';
import {
  buildPostgreSQLExplainSQL,
  parsePostgreSQLQueryPlan,
  pgFormatter,
  type PostgreSQLExplain,
} from '../../core';
import { mapPostgresError } from '../../core/errors/errorMapper';
import {
  PgDriverType,
  type PgClientOrPoolClient,
  type PgTimeouts,
} from '../connections';
import { pgPortal, type PgPortalBatch } from './portal';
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
  SQLExecutorCapabilities<PgTimeouts, PostgreSQLExplain>
>;

let openedPortals = 0;

export const pgSQLExecutor = ({
  serializer,
  onTimeoutRestoreError,
}: {
  serializer: JSONSerializer;
  onTimeoutRestoreError?: ((error: unknown) => void) | undefined;
}): PgSQLExecutor => {
  async function executeBatch<Result extends QueryResultRow = QueryResultRow>(
    client: PgClientOrPoolClient,
    sqls: SQL[],
    kind: 'query' | 'command' | 'explain',
    options?: BatchSQLCommandOptions<PgTimeouts>,
  ): Promise<QueryResult<Result>[]> {
    const results: QueryResult<Result>[] = Array<QueryResult<Result>>(
      sqls.length,
    );

    const previous =
      options?.timeouts !== undefined ||
      options?.timeoutMS !== undefined ||
      options?.lockTimeoutMS !== undefined
        ? await setTimeouts(client, options, serializer)
        : undefined;
    try {
      //TODO: make it smarter at some point
      for (let i = 0; i < sqls.length; i++) {
        const { query, params } = pgFormatter.format(sqls[i]!, {
          serializer,
        });
        tracer.info(kind === 'command' ? 'db:sql:command' : 'db:sql:query', {
          query,
          params,
          debugSQL: pgFormatter.describe(sqls[i]!, { serializer }),
        });
        try {
          const statement = {
            text: query,
            values: params,
            queryMode: 'extended',
          };
          let result =
            kind === 'explain'
              ? await client.query<Result>(statement)
              : params.length > 0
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
            kind === 'command'
              ? 'db:sql:batch_command:execute:error'
              : 'db:sql:batch_query:execute:error',
            { error },
          );
          throw mapPostgresError(error);
        }
      }
    } finally {
      if (previous !== undefined)
        await restoreTimeouts(
          client,
          previous,
          serializer,
          onTimeoutRestoreError,
        );
    }
    return results;
  }

  async function* stream<Result extends QueryResultRow = QueryResultRow>(
    client: PgClientOrPoolClient,
    sql: SQL,
    options?: SQLQueryOptions<PgTimeouts>,
  ): AsyncGenerator<Result[]> {
    const { query, params } = pgFormatter.format(sql, { serializer });
    if (
      client.pipeline ||
      client.getTransactionStatus() !== 'T' ||
      (params.length === 0 && mayHaveSeveralStatements(query))
    ) {
      const [result] = await executeBatch<Result>(
        client,
        [sql],
        'query',
        options,
      );
      yield* inBatches(result!.rows);
      return;
    }

    tracer.info('db:sql:query', {
      query,
      params,
      debugSQL: pgFormatter.describe(sql, { serializer }),
    });

    const portal = pgPortal<Result>(client, {
      name: `dumbo_stream_${++openedPortals}`,
      batchSize: streamBatchSize,
    });
    const readWithTimeouts = async (
      read: () => Promise<PgPortalBatch<Result>>,
    ) => {
      const previous = await setTimeouts(client, options, serializer);
      try {
        return await read();
      } finally {
        await restoreTimeouts(
          client,
          previous,
          serializer,
          onTimeoutRestoreError,
        );
      }
    };
    let hasFailed = false;
    try {
      let batch = await readWithTimeouts(() => portal.open(query, params));

      while (batch.rows.length > 0) {
        yield options?.mapping
          ? batch.rows.map((row) => mapSQLQueryResult(row, options.mapping!))
          : batch.rows;
        if (!batch.hasMore) break;
        batch = await readWithTimeouts(portal.next);
      }
    } catch (error) {
      hasFailed = true;
      tracer.error('db:sql:query:execute:error', { error });
      throw mapPostgresError(error);
    } finally {
      await portal.close().catch((error) => {
        if (!hasFailed) throw mapPostgresError(error);
      });
    }
  }

  return {
    driverType: PgDriverType,
    explain: async (client, sql, options) => {
      const explainSQL = buildPostgreSQLExplainSQL(sql, options);
      const [result] = await executeBatch(
        client,
        [explainSQL],
        'explain',
        options,
      );
      return parsePostgreSQLQueryPlan(result!.rows);
    },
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
    stream,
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
