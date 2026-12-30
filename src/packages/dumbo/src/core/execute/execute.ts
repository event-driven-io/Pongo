import type {
  Connection,
  InferExecutorCapabilitiesFromConnection,
} from '../connections';
import { getDatabaseType, type DatabaseDriverType } from '../drivers';
import {
  DumboError,
  InvalidOperationError,
  type DumboErrorOptions,
} from '../errors';
import type { QueryResult, QueryResultRow } from '../query';
import type { JSONDeserializeOptions, JSONSerializer } from '../serializer';
import type { SQL, SQLFormatter } from '../sql';
import { Abort, type AbortContext, type AbortOptions } from '../taskProcessing';
import type { SQLExecutorCapabilities, SQLExplainOptions } from './explain';
import { rejectSQLTimeouts, type SQLTimeouts } from './timeouts';

export const mayHaveSeveralStatements = (query: string): boolean =>
  /;\s*\S/.test(query);

export const mapColumnToJSON = (
  column: string,
  serializer: JSONSerializer,
  options?: JSONDeserializeOptions,
) => ({
  [column]: (value: unknown) => {
    if (typeof value === 'string') {
      try {
        return serializer.deserialize(value, options);
      } catch {
        // ignore
      }
    }

    return value;
  },
});

export const mapColumnToBigint = (column: string) => ({
  [column]: (value: unknown) => {
    if (typeof value === 'number' || typeof value === 'string') {
      return BigInt(value);
    }

    return value;
  },
});

export const mapColumnToDate = (column: string) => ({
  [column]: (value: unknown) => {
    if (typeof value === 'number' || typeof value === 'string') {
      return new Date(value);
    }

    return value;
  },
});

export const mapSQLQueryResult = <T>(
  result: T,
  mapping: SQLQueryResultColumnMapping,
) => {
  if (typeof result !== 'object' || result === null) return result;

  const mappedResult: Record<string, unknown> = {
    ...(result as Record<string, unknown>),
  };

  for (const column of Object.keys(mapping)) {
    if (column in mappedResult) {
      mappedResult[column] = mapping[column]!(mappedResult[column]);
    }
  }

  return mappedResult as T;
};

export type SQLQueryResultColumnMapping = {
  [column: string]: (value: unknown) => unknown;
};

export type SQLQueryOptions<Timeouts extends SQLTimeouts = never> =
  AbortOptions & {
    timeouts?: Timeouts | undefined;
    timeoutMS?: number | undefined;
    lockTimeoutMS?: number | undefined;
    mapping?: SQLQueryResultColumnMapping;
  };

export type SQLCommandOptions<Timeouts extends SQLTimeouts = never> =
  AbortOptions & {
    timeouts?: Timeouts | undefined;
    timeoutMS?: number | undefined;
    lockTimeoutMS?: number | undefined;
    mapping?: SQLQueryResultColumnMapping;
  };

export type BatchSQLCommandOptions<Timeouts extends SQLTimeouts = never> =
  SQLCommandOptions<Timeouts> & {
    assertChanges?: boolean;
  };

export class BatchCommandNoChangesError extends DumboError {
  static readonly ErrorCode: number = 409;
  static readonly ErrorType: string = 'BatchCommandNoChangesError';

  readonly statementIndex: number;

  constructor(
    statementIndex: number,
    options?: string | Omit<DumboErrorOptions, 'status'>,
  ) {
    const { message, ...rest } =
      typeof options === 'string' ? { message: options } : (options ?? {});
    super({
      ...rest,
      status: BatchCommandNoChangesError.ErrorCode,
      code: rest.code ?? 'DMB_ERR_BATCH_COMMAND_NO_CHANGES',
      message:
        message ?? `Batch command at index ${statementIndex} affected no rows`,
    });
    this.errorType = BatchCommandNoChangesError.ErrorType;
    this.name = 'BatchCommandNoChangesError';
    this.statementIndex = statementIndex;

    Object.setPrototypeOf(this, BatchCommandNoChangesError.prototype);
  }
}

export type DbSQLExecutorOptions = {
  serializer: JSONSerializer;
};

export interface DbSQLExecutor<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  DbClient = unknown,
  Capabilities extends SQLExecutorCapabilities = SQLExecutorCapabilities,
> {
  driverType: DriverType;
  explain?(
    client: DbClient,
    sql: SQL,
    options?: SQLExplainOptions<
      Capabilities['timeouts'],
      Capabilities['explain']['options']
    >,
  ): Promise<Capabilities['explain']['plan']>;
  query<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sql: SQL,
    options?: SQLQueryOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>>;
  batchQuery<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sqls: SQL[],
    options?: SQLQueryOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>[]>;
  stream?<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sql: SQL,
    options?: SQLQueryOptions<Capabilities['timeouts']>,
  ): AsyncIterable<Result[]>;
  command<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sql: SQL,
    options?: SQLCommandOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>>;
  batchCommand<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sqls: SQL[],
    options?: BatchSQLCommandOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>[]>;
  formatter: SQLFormatter;
}

export interface SQLExecutor<
  Capabilities extends SQLExecutorCapabilities = SQLExecutorCapabilities,
> {
  explain(
    sql: SQL,
    options?: SQLExplainOptions<
      Capabilities['timeouts'],
      Capabilities['explain']['options']
    >,
  ): Promise<Capabilities['explain']['plan']>;
  query<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: SQLQueryOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>>;
  batchQuery<Result extends QueryResultRow = QueryResultRow>(
    sqls: SQL[],
    options?: SQLQueryOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>[]>;
  stream<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: SQLQueryOptions<Capabilities['timeouts']>,
  ): AsyncIterable<Result[]>;
  command<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: SQLCommandOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>>;
  batchCommand<Result extends QueryResultRow = QueryResultRow>(
    sqls: SQL[],
    options?: BatchSQLCommandOptions<Capabilities['timeouts']>,
  ): Promise<QueryResult<Result>[]>;
}

export interface WithSQLExecutor<
  Capabilities extends SQLExecutorCapabilities = SQLExecutorCapabilities,
> {
  execute: SQLExecutor<Capabilities>;
}

export const streamBatchSize = 1000;

export function* inBatches<Result>(rows: Result[]): Generator<Result[]> {
  for (let start = 0; start < rows.length; start += streamBatchSize)
    yield rows.slice(start, start + streamBatchSize);
}

export async function* streamUntilAborted<Result>(
  batches: AsyncIterable<Result[]> | Iterable<Result[]>,
  options: AbortOptions | undefined,
): AsyncGenerator<Result[]> {
  for await (const rows of batches) {
    yield rows;
    Abort.throwIfAborted(options);
  }
}

export const sqlExecutor = <
  DbClient = unknown,
  Capabilities extends SQLExecutorCapabilities = SQLExecutorCapabilities,
>(
  dbExecutor: DbSQLExecutor<DatabaseDriverType, DbClient, Capabilities>,
  options: {
    connect: (context: AbortContext) => Promise<DbClient>;
    close?: (client: DbClient, error?: unknown) => Promise<void>;
  },
): SQLExecutor<Capabilities> => ({
  explain: (sql, queryOptions) =>
    executeInNewDbClient(
      async (client) => {
        if (!dbExecutor.explain)
          throw new InvalidOperationError(
            `EXPLAIN is not supported for ${getDatabaseType(dbExecutor.driverType)}`,
          );
        return dbExecutor.explain(client, sql, queryOptions);
      },
      { ...options, ...queryOptions },
    ),
  query: (sql, queryOptions) =>
    executeInNewDbClient(
      (client) => dbExecutor.query(client, sql, queryOptions),
      { ...options, ...queryOptions },
    ),
  batchQuery: (sqls, queryOptions) =>
    executeInNewDbClient(
      (client) => dbExecutor.batchQuery(client, sqls, queryOptions),
      { ...options, ...queryOptions },
    ),
  async *stream<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    queryOptions?: SQLQueryOptions<Capabilities['timeouts']>,
  ) {
    Abort.throwIfAborted(queryOptions);

    const client = await options.connect({ abort: Abort.from(queryOptions) });
    try {
      yield* streamUntilAborted(
        dbExecutor.stream
          ? dbExecutor.stream<Result>(client, sql, queryOptions)
          : inBatches(
              (await dbExecutor.query<Result>(client, sql, queryOptions)).rows,
            ),
        queryOptions,
      );
    } catch (error) {
      if (options.close) await options.close(client, error);

      throw error;
    }
  },
  command: (sql, commandOptions) =>
    executeInNewDbClient(
      (client) => dbExecutor.command(client, sql, commandOptions),
      { ...options, ...commandOptions },
    ),
  batchCommand: (sqls, commandOptions) =>
    executeInNewDbClient(
      (client) => dbExecutor.batchCommand(client, sqls, commandOptions),
      { ...options, ...commandOptions },
    ),
});

export const sqlExecutorInNewConnection = <
  ConnectionType extends Connection,
>(options: {
  driverType: ConnectionType['driverType'];
  connection: (context: AbortContext) => Promise<ConnectionType>;
}): SQLExecutor<InferExecutorCapabilitiesFromConnection<ConnectionType>> => ({
  explain: (sql, queryOptions) =>
    executeInNewConnection(
      (connection) => connection.execute.explain(sql, queryOptions),
      { ...options, abort: queryOptions?.abort },
    ),
  query: (sql, queryOptions) =>
    executeInNewConnection(
      (connection) => connection.execute.query(sql, queryOptions),
      { ...options, abort: queryOptions?.abort },
    ),
  batchQuery: (sqls, queryOptions) =>
    executeInNewConnection(
      (connection) => connection.execute.batchQuery(sqls, queryOptions),
      { ...options, abort: queryOptions?.abort },
    ),
  async *stream<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    queryOptions?: SQLQueryOptions<
      InferExecutorCapabilitiesFromConnection<ConnectionType>['timeouts']
    >,
  ) {
    Abort.throwIfAborted(queryOptions);

    const connection = await options.connection({
      abort: Abort.from(queryOptions),
    });
    try {
      yield* connection.execute.stream<Result>(sql, queryOptions);
    } finally {
      await connection.close();
    }
  },
  command: (sql, commandOptions) =>
    executeInNewConnection(
      (connection) => connection.execute.command(sql, commandOptions),
      { ...options, abort: commandOptions?.abort },
    ),
  batchCommand: (sqls, commandOptions) =>
    executeInNewConnection(
      (connection) => connection.execute.batchCommand(sqls, commandOptions),
      { ...options, abort: commandOptions?.abort },
    ),
});

export const sqlExecutorInAmbientConnection = <
  ConnectionType extends Connection,
>(options: {
  driverType: ConnectionType['driverType'];
  connection: (context: AbortContext) => Promise<ConnectionType>;
}): SQLExecutor<InferExecutorCapabilitiesFromConnection<ConnectionType>> => ({
  explain: (sql, queryOptions) =>
    executeInAmbientConnection(
      (connection) => connection.execute.explain(sql, queryOptions),
      { ...options, abort: queryOptions?.abort },
    ),
  query: (sql, queryOptions) =>
    executeInAmbientConnection(
      (connection) => connection.execute.query(sql, queryOptions),
      { ...options, abort: queryOptions?.abort },
    ),
  batchQuery: (sqls, queryOptions) =>
    executeInAmbientConnection(
      (connection) => connection.execute.batchQuery(sqls, queryOptions),
      { ...options, abort: queryOptions?.abort },
    ),
  async *stream<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    queryOptions?: SQLQueryOptions<
      InferExecutorCapabilitiesFromConnection<ConnectionType>['timeouts']
    >,
  ) {
    Abort.throwIfAborted(queryOptions);

    const connection = await options.connection({
      abort: Abort.from(queryOptions),
    });
    yield* connection.execute.stream<Result>(sql, queryOptions);
  },
  command: (sql, commandOptions) =>
    executeInAmbientConnection(
      (connection) => connection.execute.command(sql, commandOptions),
      { ...options, abort: commandOptions?.abort },
    ),
  batchCommand: (sqls, commandOptions) =>
    executeInAmbientConnection(
      (connection) => connection.execute.batchCommand(sqls, commandOptions),
      { ...options, abort: commandOptions?.abort },
    ),
});

export const executeInNewDbClient = async <
  DbClient = unknown,
  Result = unknown,
>(
  handle: (client: DbClient) => Promise<Result>,
  options: {
    connect: (context: AbortContext) => Promise<DbClient>;
    close?: (client: DbClient, error?: unknown) => Promise<void>;
  } & AbortOptions,
): Promise<Result> => {
  Abort.throwIfAborted(options);

  const { connect, close } = options;
  const client = await connect({ abort: Abort.from(options) });
  try {
    return await handle(client);
  } catch (error) {
    if (close) await close(client, error);

    throw error;
  }
};

export const executeInNewConnection = async <
  ConnectionType extends Connection,
  Result,
>(
  handle: (connection: ConnectionType) => Promise<Result>,
  options: {
    connection: (context: AbortContext) => Promise<ConnectionType>;
  } & AbortOptions,
) => {
  Abort.throwIfAborted(options);

  const connection = await options.connection({ abort: Abort.from(options) });
  try {
    return await handle(connection);
  } finally {
    await connection.close();
  }
};

export const executeInAmbientConnection = async <
  ConnectionType extends Connection,
  Result,
>(
  handle: (connection: ConnectionType) => Promise<Result>,
  options: {
    connection: (context: AbortContext) => Promise<ConnectionType>;
  } & AbortOptions & { timeouts?: SQLTimeouts | undefined },
) => {
  Abort.throwIfAborted(options);
  rejectSQLTimeouts(options.timeouts);

  const connection = await options.connection({ abort: Abort.from(options) });
  return handle(connection);
};
