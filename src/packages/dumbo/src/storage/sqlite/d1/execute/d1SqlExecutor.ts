import type {
  BatchSQLCommandOptions,
  DbSQLExecutor,
  QueryResult,
  QueryResultRow,
  SQL,
  SQLCommandOptions,
  SQLQueryOptions,
} from '../../../../core';
import { mapSQLQueryResult, tracer } from '../../../../core';
import { sqliteFormatter } from '../../core';
import type { D1Client, D1DriverType } from '../connections';
import { mapD1Error } from '../errors/errorMapper';

export const d1SQLExecutor = (): DbSQLExecutor<
  D1DriverType,
  D1Client,
  Record<string, never>
> => ({
  driverType: 'SQLite:d1',
  formatter: sqliteFormatter,

  query: async <Result extends QueryResultRow>(
    client: D1Client,
    sql: SQL,
    options?: SQLQueryOptions<Record<string, never>>,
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
    options?: SQLQueryOptions<Record<string, never>>,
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
    options?: SQLCommandOptions<Record<string, never>>,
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
    options?: BatchSQLCommandOptions<Record<string, never>>,
  ): Promise<QueryResult<Result>[]> => {
    try {
      return await client.batchCommand<Result>(sqls, options);
    } catch (error) {
      tracer.error('db:sql:batch_command:execute:error', { error });
      throw mapD1Error(error);
    }
  },
});
