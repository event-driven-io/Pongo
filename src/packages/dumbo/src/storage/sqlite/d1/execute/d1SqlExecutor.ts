import type {
  BatchSQLCommandOptions,
  DbSQLExecutor,
  QueryResult,
  QueryResultRow,
  SQL,
  SQLCommandOptions,
  SQLExecutorCapabilities,
  SQLQueryOptions,
} from '../../../../core';
import { mapSQLQueryResult, tracer } from '../../../../core';
import {
  sqliteFormatter,
  sqliteQueryPlan,
  type SQLiteExplain,
} from '../../core';
import type { D1Client, D1DriverType } from '../connections';
import { mapD1Error } from '../errors/errorMapper';

type D1SQLExecutor = DbSQLExecutor<
  D1DriverType,
  D1Client,
  SQLExecutorCapabilities<never, SQLiteExplain>
>;

export const d1SQLExecutor = (): D1SQLExecutor => {
  const executor: D1SQLExecutor = {
    driverType: 'SQLite:d1',
    formatter: sqliteFormatter,

    query: async <Result extends QueryResultRow>(
      client: D1Client,
      sql: SQL,
      options?: SQLQueryOptions,
    ): Promise<QueryResult<Result>> => {
      try {
        const result = await client.query<Result>(sql, options);

        if (options?.mapping) {
          return {
            ...result,
            rows: result.rows.map((row) =>
              mapSQLQueryResult(row, options.mapping!),
            ),
          };
        }

        return result;
      } catch (error) {
        tracer.error('db:sql:query:execute:error', { error });
        throw mapD1Error(error);
      }
    },

    batchQuery: async <Result extends QueryResultRow>(
      client: D1Client,
      sqls: SQL[],
      options?: SQLQueryOptions,
    ): Promise<QueryResult<Result>[]> => {
      try {
        const results = await client.batchQuery<Result>(sqls, options);

        if (options?.mapping) {
          return results.map((result) => ({
            ...result,
            rows: result.rows.map((row) =>
              mapSQLQueryResult(row, options.mapping!),
            ),
          }));
        }

        return results;
      } catch (error) {
        tracer.error('db:sql:batch_query:execute:error', { error });
        throw mapD1Error(error);
      }
    },

    command: async <Result extends QueryResultRow>(
      client: D1Client,
      sql: SQL,
      options?: SQLCommandOptions,
    ): Promise<QueryResult<Result>> => {
      try {
        return await client.command<Result>(sql, options);
      } catch (error) {
        tracer.error('db:sql:command:execute:error', { error });
        throw mapD1Error(error);
      }
    },

    batchCommand: async <Result extends QueryResultRow>(
      client: D1Client,
      sqls: SQL[],
      options?: BatchSQLCommandOptions,
    ): Promise<QueryResult<Result>[]> => {
      try {
        return await client.batchCommand<Result>(sqls, options);
      } catch (error) {
        tracer.error('db:sql:batch_command:execute:error', { error });
        throw mapD1Error(error);
      }
    },
  };
  return {
    ...executor,
    explain: (client, sql, options) =>
      sqliteQueryPlan((plan) => executor.query(client, plan, options), sql),
  };
};
