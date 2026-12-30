import type {
  DuckDBConnection as DuckDBClient,
  DuckDBResult,
  DuckDBValueConverter,
} from '@duckdb/node-api';
import {
  DuckDBTypeId,
  JSDuckDBValueConverter,
  ResultReturnType,
} from '@duckdb/node-api';
import {
  BatchCommandNoChangesError,
  createConnection,
  databaseTransaction,
  executeInNestedTransaction,
  InvalidOperationError,
  mapSQLQueryResult,
  mayHaveSeveralStatements,
  rejectSQLTimeouts,
  SQL,
  sqlExecutor,
  tracer,
  transactionFactoryWithDbClient,
} from '../../../core';
import type {
  BatchSQLCommandOptions,
  Connection,
  ConnectionTypes,
  DatabaseConnectionOptions,
  DatabaseTransaction,
  DatabaseTransactionOptions,
  DbClientTransactionContext,
  DbSQLExecutor,
  JSONSerializer,
  QueryResult,
  QueryResultRow,
  SQLExecutorCapabilities,
  SQLQueryOptions,
  SQLQueryResultColumnMapping,
} from '../../../core';
import {
  isAbortedTransactionError,
  mapDuckDBError,
} from '../errors/errorMapper';
import { duckdbFormatter } from '../sql/formatter';
import { parseDuckDBQueryPlan, type DuckDBExplain } from './explain';
import { bindParameters } from './parameters';

export type DuckDBDriverType = 'DuckDB:node-api';
export const DuckDBDriverType: DuckDBDriverType = 'DuckDB:node-api';

export type { DuckDBClient };

export type DuckDBTransactionOptions = DatabaseTransactionOptions;

export type DuckDBTransaction = DatabaseTransaction<
  DuckDBConnection,
  DuckDBTransactionOptions
>;

export type DuckDBConnection = Connection<
  DuckDBConnection,
  ConnectionTypes<
    DuckDBDriverType,
    DuckDBClient,
    DuckDBTransaction,
    DatabaseConnectionOptions<
      DuckDBDriverType,
      never,
      DuckDBTransactionOptions
    >,
    DuckDBExplain
  >
>;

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

const rowParser = (
  result: Pick<DuckDBResult, 'columnTypes' | 'deduplicatedColumnNames'>,
  serializer: JSONSerializer,
  mapping: SQLQueryResultColumnMapping | undefined,
) => {
  const columnTypes = result.columnTypes();
  const jsonColumns = result
    .deduplicatedColumnNames()
    .filter((_, index) => columnTypes[index]?.alias === 'JSON');

  return <Result extends QueryResultRow>(
    rows: Record<string, unknown>[],
  ): Result[] => {
    for (const row of rows)
      for (const column of jsonColumns)
        if (row[column] !== null)
          row[column] = serializer.deserialize(row[column] as string);

    return (
      mapping ? rows.map((row) => mapSQLQueryResult(row, mapping)) : rows
    ) as Result[];
  };
};

type DuckDBStatements = {
  run: <Result>(statement: () => Promise<Result>) => Promise<Result>;
  stop: (client: DuckDBClient) => Promise<void>;
};

const duckdbStatements = (): DuckDBStatements => {
  const running = new Set<Promise<unknown>>();
  let isStopped = false;

  return {
    run: async (statement) => {
      if (isStopped)
        throw new InvalidOperationError('DuckDB connection has been closed');

      const result = statement();
      running.add(result);
      try {
        return await result;
      } finally {
        running.delete(result);
      }
    },
    stop: async (client) => {
      isStopped = true;
      client.interrupt();
      const interrupting = setInterval(() => client.interrupt(), 10);
      try {
        await Promise.allSettled(running);
        await client.run('SELECT 1').catch(() => {});
      } finally {
        clearInterval(interrupting);
      }
    },
  };
};

type StatementKind = 'query' | 'command';

const runStatement = async <Result extends QueryResultRow>(
  client: DuckDBClient,
  sql: SQL,
  kind: StatementKind,
  serializer: JSONSerializer,
  statements: DuckDBStatements,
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
    const reader = await statements.run(() =>
      params.length > 0 || mayHaveSeveralStatements(query)
        ? client.runAndReadAll(query, values, types)
        : client.runAndReadAll(query),
    );

    const returnsRows =
      kind === 'query' || reader.returnType === ResultReturnType.QUERY_RESULT;
    const rows = returnsRows
      ? rowParser(
          reader,
          serializer,
          options?.mapping,
        )<Result>(reader.convertRowObjects(convertValue))
      : [];

    return {
      rowCount: returnsRows ? rows.length : reader.rowsChanged,
      rows,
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

const runStatements = async <Result extends QueryResultRow>(
  client: DuckDBClient,
  sqls: SQL[],
  kind: StatementKind,
  serializer: JSONSerializer,
  statements: DuckDBStatements,
  options: BatchSQLCommandOptions | undefined,
): Promise<QueryResult<Result>[]> => {
  rejectSQLTimeouts(options?.timeouts);
  const results: QueryResult<Result>[] = [];

  for (let i = 0; i < sqls.length; i++) {
    const result = await runStatement<Result>(
      client,
      sqls[i]!,
      kind,
      serializer,
      statements,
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
};

export async function* streamRows<Result extends QueryResultRow>(
  client: DuckDBClient,
  sql: SQL,
  serializer: JSONSerializer,
  options: SQLQueryOptions | undefined,
): AsyncGenerator<Result[]> {
  rejectSQLTimeouts(options?.timeouts);
  const { query, params } = duckdbFormatter.format(sql, { serializer });
  tracer.info('db:sql:query', {
    query,
    params,
    debugSQL: duckdbFormatter.describe(sql, { serializer }),
  });

  let result: DuckDBResult | undefined;
  try {
    const { values, types } = bindParameters(params);
    result =
      params.length > 0
        ? await client.stream(query, values, types)
        : await client.stream(query);
    const parseRows = rowParser(result, serializer, options?.mapping);

    for await (const rows of result.yieldConvertedRowObjects(convertValue))
      if (rows.length > 0) yield parseRows<Result>(rows);
  } catch (error) {
    tracer.error('db:sql:query:execute:error', { error });
    throw mapDuckDBError(error);
  } finally {
    result?.closeSync();
  }
}

const duckdbSQLExecutor = ({
  serializer,
  statements,
}: {
  serializer: JSONSerializer;
  statements: DuckDBStatements;
}): DuckDBSQLExecutor => ({
  driverType: DuckDBDriverType,
  explain: async (client, sql, options) => {
    const { query } = duckdbFormatter.format(sql, { serializer });
    if (
      mayHaveSeveralStatements(query) &&
      (await client.extractStatements(query)).count > 1
    )
      throw new InvalidOperationError(
        'DuckDB can only explain one statement at a time',
      );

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
    options?: SQLQueryOptions<never>,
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
    options?: SQLQueryOptions<never>,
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
    options?: BatchSQLCommandOptions<never>,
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
    options?: BatchSQLCommandOptions<never>,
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

const runTransactionStatement = async (
  client: Promise<DuckDBClient>,
  statement: string,
): Promise<void> => {
  try {
    await (await client).run(statement);
  } catch (error) {
    throw mapDuckDBError(error);
  }
};

const ensureNotAborted = async (
  client: Promise<DuckDBClient>,
): Promise<void> => {
  try {
    await (await client).run('SELECT 1');
  } catch (error) {
    if (!isAbortedTransactionError(error)) throw mapDuckDBError(error);
    throw new InvalidOperationError(
      'Transaction was rolled back because a statement in it failed. Let the error leave the transaction',
    );
  }
};

const duckdbTransaction =
  (
    connection: () => DuckDBConnection,
    serializer: JSONSerializer,
    statements: DuckDBStatements,
  ) =>
  (
    context: DbClientTransactionContext<DuckDBClient, DuckDBTransactionOptions>,
  ): DuckDBTransaction => {
    const { options, client } = context;
    const allowNestedTransactions = options.allowNestedTransactions ?? false;

    const commitOrRollBack = async () => {
      try {
        await ensureNotAborted(client);
        await runTransactionStatement(client, 'COMMIT');
      } catch (commitError) {
        await runTransactionStatement(client, 'ROLLBACK').catch(() => {});
        throw commitError;
      }
    };

    const lifecycle = databaseTransaction(
      {
        begin: async () => {
          rejectSQLTimeouts(options.timeouts);
          await runTransactionStatement(
            client,
            options.readonly
              ? 'BEGIN TRANSACTION READ ONLY'
              : 'BEGIN TRANSACTION',
          );
        },
        commit: commitOrRollBack,
        rollback: () => runTransactionStatement(client, 'ROLLBACK'),
      },
      {
        abort: options.abort,
        allowNestedTransactions,
        onTransactionFinished: context.onTransactionFinished,
      },
    );

    const transaction: DuckDBTransaction = {
      connection: connection(),
      driverType: DuckDBDriverType,
      begin: lifecycle.begin,
      commit: lifecycle.commit,
      rollback: lifecycle.rollback,
      execute: sqlExecutor(duckdbSQLExecutor({ serializer, statements }), {
        connect: () => client,
      }),
      withTransaction: async (handle, nestedOptions) => {
        rejectSQLTimeouts(nestedOptions?.timeouts);
        return executeInNestedTransaction(transaction, handle, nestedOptions);
      },
      _transactionOptions: { ...options, allowNestedTransactions },
    };

    return transaction;
  };

export type DuckDBConnectionOptions = {
  connect: () => Promise<DuckDBClient>;
  serializer: JSONSerializer;
  transactionOptions?: DuckDBTransactionOptions | undefined;
};

export const duckdbConnection = (
  options: DuckDBConnectionOptions,
): DuckDBConnection => {
  const statements = duckdbStatements();

  return createConnection<DuckDBConnection>({
    driverType: DuckDBDriverType,
    connect: async () => {
      try {
        return await options.connect();
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
    close: async (client) => {
      try {
        await statements.stop(client);
        client.closeSync();
      } catch (error) {
        throw mapDuckDBError(error);
      }
    },
    transactionFactory: (connect, connection) =>
      transactionFactoryWithDbClient<
        DuckDBConnection,
        DuckDBTransactionOptions
      >({
        connect,
        defaultOptions: options.transactionOptions,
        initTransaction: duckdbTransaction(
          connection,
          options.serializer,
          statements,
        ),
      }),
    executor: ({ serializer }) => duckdbSQLExecutor({ serializer, statements }),
    serializer: options.serializer,
    connectionOptions: {
      driverType: DuckDBDriverType,
      ...(options.transactionOptions
        ? { transactionOptions: options.transactionOptions }
        : {}),
    },
  });
};
