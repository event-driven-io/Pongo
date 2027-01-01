import type {
  DuckDBResultReader,
  DuckDBValueConverter,
} from '@duckdb/node-api';
import {
  DuckDBTypeId,
  JSDuckDBValueConverter,
  ResultReturnType,
} from '@duckdb/node-api';
import {
  BatchCommandNoChangesError,
  InvalidOperationError,
  mapSQLQueryResult,
  SQL,
  tracer,
} from '../../../core';
import type {
  BatchSQLCommandOptions,
  DbSQLExecutor,
  JSONSerializer,
  QueryResult,
  QueryResultRow,
  SQLExecutorCapabilities,
  SQLQueryOptions,
} from '../../../core';
import { guardExclusiveAccess } from '../../../core/taskProcessing';
import { DuckDBDriverType, type DuckDBClient } from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';
import { duckdbFormatter } from '../sql/formatter';
import { parseDuckDBQueryPlan, type DuckDBExplain } from './explain';
import { bindParameters } from './parameters';
import { withTimeouts, type DuckDBTimeouts } from './timeouts';

export type DuckDBSQLExecutor = DbSQLExecutor<
  DuckDBDriverType,
  DuckDBClient,
  SQLExecutorCapabilities<DuckDBTimeouts, DuckDBExplain>
>;

const convertValue: DuckDBValueConverter<unknown> = (value, type, converter) =>
  value !== null &&
  (type.typeId === DuckDBTypeId.DECIMAL || type.typeId === DuckDBTypeId.TIME)
    ? String(value)
    : JSDuckDBValueConverter(
        value,
        type,
        converter as Parameters<typeof JSDuckDBValueConverter>[2],
      );

const readRows = (
  reader: DuckDBResultReader,
  serializer: JSONSerializer,
): Record<string, unknown>[] => {
  const rows = reader.convertRowObjects(convertValue);
  const columnTypes = reader.columnTypes();
  const jsonColumns = reader
    .deduplicatedColumnNames()
    .filter((_, index) => columnTypes[index]?.alias === 'JSON');

  for (const row of rows)
    for (const column of jsonColumns)
      if (row[column] !== null)
        row[column] = serializer.deserialize(row[column] as string);

  return rows;
};

export type DuckDBRunningStatements = {
  run: <Result>(statement: () => Promise<Result>) => Promise<Result>;
  stop: (client: DuckDBClient) => Promise<void>;
};

export const duckdbRunningStatements = (): DuckDBRunningStatements => {
  const inOrder = guardExclusiveAccess({
    maxQueueSize: Number.MAX_SAFE_INTEGER,
  });
  let isStopped = false;

  return {
    run: (statement) =>
      inOrder.execute(async () => {
        if (isStopped)
          throw new InvalidOperationError('DuckDB connection has been closed');
        return statement();
      }),
    stop: async (client) => {
      isStopped = true;
      client.interrupt();
      const interrupting = setInterval(() => client.interrupt(), 10);
      try {
        await inOrder.waitForEndOfProcessing();
        await client.run('SELECT 1').catch(() => {});
      } finally {
        clearInterval(interrupting);
      }
    },
  };
};

const mayHaveSeveralStatements = (query: string): boolean =>
  /;\s*\S/.test(query);

type StatementKind = 'query' | 'command';

const runStatement = async <Result extends QueryResultRow>(
  client: DuckDBClient,
  sql: SQL,
  kind: StatementKind,
  serializer: JSONSerializer,
  options: SQLQueryOptions<DuckDBTimeouts> | undefined,
): Promise<QueryResult<Result>> => {
  const { query, params } = duckdbFormatter.format(sql, { serializer });
  tracer.info(kind === 'query' ? 'db:sql:query' : 'db:sql:command', {
    query,
    params,
    debugSQL: duckdbFormatter.describe(sql, { serializer }),
  });

  try {
    const { values, types } = bindParameters(params);
    const reader = await (params.length > 0 || mayHaveSeveralStatements(query)
      ? client.runAndReadAll(query, values, types)
      : client.runAndReadAll(query));

    const returnsRows =
      kind === 'query' || reader.returnType === ResultReturnType.QUERY_RESULT;
    const rows = returnsRows ? (readRows(reader, serializer) as Result[]) : [];
    const mappedRows = options?.mapping
      ? rows.map((row) => mapSQLQueryResult(row, options.mapping!))
      : rows;

    return {
      rowCount: returnsRows ? mappedRows.length : reader.rowsChanged,
      rows: mappedRows,
    };
  } catch (error) {
    tracer.error(
      kind === 'query'
        ? 'db:sql:batch_query:execute:error'
        : 'db:sql:batch_command:execute:error',
      { error },
    );
    throw mapDuckDBError(error);
  }
};

const runStatements = <Result extends QueryResultRow>(
  client: DuckDBClient,
  sqls: SQL[],
  kind: StatementKind,
  serializer: JSONSerializer,
  statements: DuckDBRunningStatements,
  options: BatchSQLCommandOptions<DuckDBTimeouts> | undefined,
): Promise<QueryResult<Result>[]> =>
  statements.run(() =>
    withTimeouts(client, options?.timeouts, async () => {
      const results: QueryResult<Result>[] = [];

      for (let i = 0; i < sqls.length; i++) {
        const result = await runStatement<Result>(
          client,
          sqls[i]!,
          kind,
          serializer,
          options,
        );
        results.push(result);

        if (
          kind === 'command' &&
          options?.assertChanges &&
          (result.rowCount ?? 0) === 0
        )
          throw new BatchCommandNoChangesError(i);
      }

      return results;
    }),
  );

export const duckdbSQLExecutor = ({
  serializer,
  statements,
}: {
  serializer: JSONSerializer;
  statements: DuckDBRunningStatements;
}): DuckDBSQLExecutor => ({
  driverType: DuckDBDriverType,
  explain: async (client, sql, options) => {
    const [result] = await runStatements(
      client,
      [SQL`EXPLAIN (FORMAT json) ${sql}`],
      'query',
      serializer,
      statements,
      options,
    );
    return parseDuckDBQueryPlan(result!.rows);
  },
  query: async <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sql: SQL,
    options?: SQLQueryOptions<DuckDBTimeouts>,
  ) =>
    (
      await runStatements<Result>(
        client,
        [sql],
        'query',
        serializer,
        statements,
        options,
      )
    )[0]!,
  batchQuery: <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sqls: SQL[],
    options?: SQLQueryOptions<DuckDBTimeouts>,
  ) =>
    runStatements<Result>(
      client,
      sqls,
      'query',
      serializer,
      statements,
      options,
    ),
  command: async <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sql: SQL,
    options?: BatchSQLCommandOptions<DuckDBTimeouts>,
  ) =>
    (
      await runStatements<Result>(
        client,
        [sql],
        'command',
        serializer,
        statements,
        options,
      )
    )[0]!,
  batchCommand: <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sqls: SQL[],
    options?: BatchSQLCommandOptions<DuckDBTimeouts>,
  ) =>
    runStatements<Result>(
      client,
      sqls,
      'command',
      serializer,
      statements,
      options,
    ),
  formatter: duckdbFormatter,
});
