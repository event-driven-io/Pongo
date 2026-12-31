import type {
  DuckDBConnection as DuckDBClient,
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
  createAmbientConnection,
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
  CreateConnectionOptions,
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

const duckdbSQLExecutor = ({
  serializer,
  statements,
}: {
  serializer: JSONSerializer;
  statements: DuckDBStatements;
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

const transactionId = async (
  client: Promise<DuckDBClient>,
): Promise<unknown> => {
  const reader = await (
    await client
  ).runAndReadAll('SELECT txid_current() AS id');
  return reader.getRowObjects()[0]?.id;
};

const ensureNoOpenTransaction = async (
  client: Promise<DuckDBClient>,
): Promise<void> => {
  try {
    if ((await transactionId(client)) !== (await transactionId(client))) return;
  } catch (error) {
    if (!isAbortedTransactionError(error)) throw mapDuckDBError(error);
  }
  throw new InvalidOperationError(
    'Cannot start a transaction: the supplied DuckDB client already has one open. Commit it or roll it back first',
  );
};

const duckdbTransaction =
  (
    connection: () => DuckDBConnection,
    serializer: JSONSerializer,
    statements: DuckDBStatements,
    beforeBegin: (client: Promise<DuckDBClient>) => Promise<void>,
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
          await beforeBegin(client);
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

export type DuckDBConnectionOptions = (
  | { connect: () => Promise<DuckDBClient>; client?: never }
  | { client: DuckDBClient; connect?: never }
) & {
  serializer: JSONSerializer;
  transactionOptions?: DuckDBTransactionOptions | undefined;
};

export const duckdbConnection = (
  options: DuckDBConnectionOptions,
): DuckDBConnection => {
  const statements = duckdbStatements();
  const { serializer, transactionOptions } = options;

  const connectionOptions: Omit<
    CreateConnectionOptions<DuckDBConnection>,
    'connect' | 'close'
  > = {
    driverType: DuckDBDriverType,
    transactionFactory: (connect, connection) =>
      transactionFactoryWithDbClient<
        DuckDBConnection,
        DuckDBTransactionOptions
      >({
        connect,
        defaultOptions: transactionOptions,
        initTransaction: duckdbTransaction(
          connection,
          serializer,
          statements,
          options.client ? ensureNoOpenTransaction : () => Promise.resolve(),
        ),
      }),
    executor: ({ serializer }) => duckdbSQLExecutor({ serializer, statements }),
    serializer,
    connectionOptions: {
      driverType: DuckDBDriverType,
      ...(transactionOptions ? { transactionOptions } : {}),
    },
  };

  if (options.client)
    return createAmbientConnection<DuckDBConnection>({
      ...connectionOptions,
      client: options.client,
    });

  return createConnection<DuckDBConnection>({
    ...connectionOptions,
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
  });
};
