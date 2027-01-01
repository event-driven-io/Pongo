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
  mapSQLQueryResult,
  rejectSQLTimeouts,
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
import type { ExclusiveAccessGuard } from '../../../core/taskProcessing';
import { DuckDBDriverType, type DuckDBClient } from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';
import { duckdbFormatter } from '../sql/formatter';
import { parseDuckDBQueryPlan, type DuckDBExplain } from './explain';
import { bindParameters } from './parameters';

export type DuckDBSQLExecutor = DbSQLExecutor<
  DuckDBDriverType,
  DuckDBClient,
  SQLExecutorCapabilities<never, DuckDBExplain>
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

const mayHaveSeveralStatements = (query: string): boolean =>
  /;\s*\S/.test(query);

type StatementKind = 'query' | 'command';

const runStatement = async <Result extends QueryResultRow>(
  client: DuckDBClient,
  sql: SQL,
  kind: StatementKind,
  serializer: JSONSerializer,
  options: SQLQueryOptions | undefined,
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
  connectionGuard: ExclusiveAccessGuard,
  options: BatchSQLCommandOptions | undefined,
): Promise<QueryResult<Result>[]> =>
  connectionGuard.execute(async () => {
    rejectSQLTimeouts(options?.timeouts);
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
  });

export const duckdbSQLExecutor = ({
  serializer,
  connectionGuard,
}: {
  serializer: JSONSerializer;
  connectionGuard: ExclusiveAccessGuard;
}): DuckDBSQLExecutor => ({
  driverType: DuckDBDriverType,
  explain: async (client, sql, options) => {
    const [result] = await runStatements(
      client,
      [SQL`EXPLAIN (FORMAT json) ${sql}`],
      'query',
      serializer,
      connectionGuard,
      options,
    );
    return parseDuckDBQueryPlan(result!.rows);
  },
  query: async <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sql: SQL,
    options?: SQLQueryOptions,
  ) =>
    (
      await runStatements<Result>(
        client,
        [sql],
        'query',
        serializer,
        connectionGuard,
        options,
      )
    )[0]!,
  batchQuery: <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sqls: SQL[],
    options?: SQLQueryOptions,
  ) =>
    runStatements<Result>(
      client,
      sqls,
      'query',
      serializer,
      connectionGuard,
      options,
    ),
  command: async <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sql: SQL,
    options?: BatchSQLCommandOptions,
  ) =>
    (
      await runStatements<Result>(
        client,
        [sql],
        'command',
        serializer,
        connectionGuard,
        options,
      )
    )[0]!,
  batchCommand: <Result extends QueryResultRow = QueryResultRow>(
    client: DuckDBClient,
    sqls: SQL[],
    options?: BatchSQLCommandOptions,
  ) =>
    runStatements<Result>(
      client,
      sqls,
      'command',
      serializer,
      connectionGuard,
      options,
    ),
  formatter: duckdbFormatter,
});
