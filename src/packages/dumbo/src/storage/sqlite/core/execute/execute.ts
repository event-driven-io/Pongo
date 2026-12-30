import type { SQLTimeouts } from '../../../../core';
import type { SQLiteDriverType } from '..';
import type { SQLFormatter } from '../../../../core';
import {
  JSONSerializer,
  mapSQLQueryResult,
  SQL,
  tracer,
  type BatchSQLCommandOptions,
  type DbSQLExecutor,
  type QueryResult,
  type QueryResultRow,
  type SQLCommandOptions,
  type SQLExecutorCapabilities,
  type SQLQueryOptions,
} from '../../../../core';
import type { DumboError } from '../../../../core/errors';
import type { SQLiteClient } from '../connections';
import { mapSqliteError } from '../errors/errorMapper';
import { sqliteFormatter } from '../sql/formatter';
import { sqliteStatements } from '../sql/sqliteStatements';
import {
  parseSQLiteQueryPlan,
  type SQLiteExplain,
  type SQLiteQueryPlan,
} from './explain';

export type SQLiteErrorMapper = (error: unknown) => DumboError;

export const sqliteExecute = async <Result = void>(
  database: SQLiteClient,
  handle: (client: SQLiteClient) => Promise<Result>,
) => {
  try {
    return await handle(database);
  } finally {
    await database.close();
  }
};

export const sqliteQueryPlan = async (
  query: (sql: SQL) => Promise<QueryResult>,
  sql: SQL,
): Promise<SQLiteQueryPlan> => {
  const [first, ...others] = sqliteStatements(
    sqliteFormatter.format(sql, { serializer: JSONSerializer }).query,
  );
  const explained = others.length > 0 ? SQL`${SQL.plain(first!)}` : sql;
  const result = await query(SQL`EXPLAIN QUERY PLAN ${explained}`);
  return parseSQLiteQueryPlan(result.rows);
};

export type SQLiteSQLExecutor<
  DriverType extends SQLiteDriverType = SQLiteDriverType,
  Timeouts extends SQLTimeouts = SQLTimeouts,
> = DbSQLExecutor<
  DriverType,
  SQLiteClient<Timeouts>,
  SQLExecutorCapabilities<Timeouts, SQLiteExplain>
>;

export const sqliteSQLExecutor = <
  DriverType extends SQLiteDriverType = SQLiteDriverType,
  Timeouts extends SQLTimeouts = SQLTimeouts,
>(
  driverType: DriverType,
  serializer: JSONSerializer,
  formatter?: SQLFormatter,
  errorMapper?: SQLiteErrorMapper,
): SQLiteSQLExecutor<DriverType, Timeouts> => {
  const executor: SQLiteSQLExecutor<DriverType, Timeouts> = {
    driverType,
    query: async <Result extends QueryResultRow = QueryResultRow>(
      client: SQLiteClient<Timeouts>,
      sql: SQL,
      options?: SQLQueryOptions<Timeouts>,
    ): Promise<QueryResult<Result>> => {
      tracer.info('db:sql:query', {
        query: (formatter ?? sqliteFormatter).format(sql, { serializer }).query,
        params: (formatter ?? sqliteFormatter).format(sql, { serializer })
          .params,
        debugSQL: (formatter ?? sqliteFormatter).describe(sql, { serializer }),
      });

      try {
        let result = await client.query<Result>(sql, options);

        if (options?.mapping) {
          result = {
            ...result,
            rows: result.rows.map((row) =>
              mapSQLQueryResult(row, options.mapping!),
            ),
          };
        }

        return result;
      } catch (error) {
        tracer.error('db:sql:query:execute:error', { error });
        throw (errorMapper ?? mapSqliteError)(error);
      }
    },
    batchQuery: async <Result extends QueryResultRow = QueryResultRow>(
      client: SQLiteClient<Timeouts>,
      sqls: SQL[],
      options?: SQLQueryOptions<Timeouts>,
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
        throw (errorMapper ?? mapSqliteError)(error);
      }
    },
    command: async <Result extends QueryResultRow = QueryResultRow>(
      client: SQLiteClient<Timeouts>,
      sql: SQL,
      options?: SQLCommandOptions<Timeouts>,
    ): Promise<QueryResult<Result>> => {
      tracer.info('db:sql:command', {
        query: (formatter ?? sqliteFormatter).format(sql, { serializer }).query,
        params: (formatter ?? sqliteFormatter).format(sql, { serializer })
          .params,
        debugSQL: (formatter ?? sqliteFormatter).describe(sql, { serializer }),
      });

      try {
        return await client.command<Result>(sql, options);
      } catch (error) {
        tracer.error('db:sql:command:execute:error', { error });
        throw (errorMapper ?? mapSqliteError)(error);
      }
    },
    batchCommand: async <Result extends QueryResultRow = QueryResultRow>(
      client: SQLiteClient<Timeouts>,
      sqls: SQL[],
      options?: BatchSQLCommandOptions<Timeouts>,
    ): Promise<QueryResult<Result>[]> => {
      try {
        return await client.batchCommand<Result>(sqls, options);
      } catch (error) {
        tracer.error('db:sql:batch_command:execute:error', { error });
        throw (errorMapper ?? mapSqliteError)(error);
      }
    },
    formatter: formatter ?? sqliteFormatter,
  };
  return {
    ...executor,
    explain: (client, sql, options) =>
      sqliteQueryPlan((plan) => executor.query(client, plan, options), sql),
  };
};
