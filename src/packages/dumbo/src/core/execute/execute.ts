import { rejectSQLTimeouts, type SQLTimeouts } from './timeouts';
import type { Connection, InferTimeoutsFromConnection } from '../connections';
import { Abort, type AbortContext, type AbortOptions } from '../taskProcessing';
import { getDatabaseType, type DatabaseDriverType } from '../drivers';
import {
  DumboError,
  InvalidOperationError,
  type DumboErrorOptions,
} from '../errors';
import type { QueryResult, QueryResultRow } from '../query';
import type { JSONDeserializeOptions, JSONSerializer } from '../serializer';
import { SQL, type SQLFormatter } from '../sql';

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
  Timeouts extends SQLTimeouts = SQLTimeouts,
> {
  driverType: DriverType;
  explain?(
    client: DbClient,
    sql: SQL,
    options?: Omit<SQLQueryOptions<Timeouts>, 'mapping'>,
  ): Promise<string[]>;
  query<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sql: SQL,
    options?: SQLQueryOptions<Timeouts>,
  ): Promise<QueryResult<Result>>;
  batchQuery<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sqls: SQL[],
    options?: SQLQueryOptions<Timeouts>,
  ): Promise<QueryResult<Result>[]>;
  command<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sql: SQL,
    options?: SQLCommandOptions<Timeouts>,
  ): Promise<QueryResult<Result>>;
  batchCommand<Result extends QueryResultRow = QueryResultRow>(
    client: DbClient,
    sqls: SQL[],
    options?: BatchSQLCommandOptions<Timeouts>,
  ): Promise<QueryResult<Result>[]>;
  formatter: SQLFormatter;
}

export interface SQLExecutor<Timeouts extends SQLTimeouts = SQLTimeouts> {
  explain(
    sql: SQL,
    options?: Omit<SQLQueryOptions<Timeouts>, 'mapping'>,
  ): Promise<string[]>;
  query<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: SQLQueryOptions<Timeouts>,
  ): Promise<QueryResult<Result>>;
  batchQuery<Result extends QueryResultRow = QueryResultRow>(
    sqls: SQL[],
    options?: SQLQueryOptions<Timeouts>,
  ): Promise<QueryResult<Result>[]>;
  command<Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: SQLCommandOptions<Timeouts>,
  ): Promise<QueryResult<Result>>;
  batchCommand<Result extends QueryResultRow = QueryResultRow>(
    sqls: SQL[],
    options?: BatchSQLCommandOptions<Timeouts>,
  ): Promise<QueryResult<Result>[]>;
}

export interface WithSQLExecutor<Timeouts extends SQLTimeouts = SQLTimeouts> {
  execute: SQLExecutor<Timeouts>;
}

export type InferDbSQLTimeouts<Executor extends DbSQLExecutor> =
  NonNullable<Parameters<Executor['query']>[2]> extends SQLQueryOptions<
    infer Timeouts
  >
    ? Timeouts
    : never;

export const sqlExecutor = <
  DbClient = unknown,
  DbExecutor extends DbSQLExecutor = DbSQLExecutor,
  Timeouts extends SQLTimeouts = InferDbSQLTimeouts<DbExecutor>,
>(
  sqlExecutor: DbExecutor &
    DbSQLExecutor<DatabaseDriverType, DbClient, Timeouts>,
  // TODO: In the longer term we should have different options for query and command
  options: {
    connect: (context: AbortContext) => Promise<DbClient>;
    close?: (client: DbClient, error?: unknown) => Promise<void>;
  },
): SQLExecutor<Timeouts> => ({
  explain: (sql, queryOptions) =>
    executeInNewDbClient(
      async (client) => {
        if (sqlExecutor.explain)
          return sqlExecutor.explain(client, sql, queryOptions);
        const databaseType = getDatabaseType(sqlExecutor.driverType);
        if (databaseType !== 'SQLite')
          throw new InvalidOperationError(
            `EXPLAIN is not supported for ${databaseType}`,
          );
        const result = await sqlExecutor.query(
          client,
          SQL`EXPLAIN QUERY PLAN ${sql}`,
          queryOptions,
        );
        return result.rows.map((row) => String(row.detail));
      },
      { ...options, ...queryOptions },
    ),
  query: (sql, queryOptions) =>
    executeInNewDbClient(
      (client) => sqlExecutor.query(client, sql, queryOptions),
      { ...options, ...queryOptions },
    ),
  batchQuery: (sqls, queryOptions) =>
    executeInNewDbClient(
      (client) => sqlExecutor.batchQuery(client, sqls, queryOptions),
      { ...options, ...queryOptions },
    ),
  command: (sql, commandOptions) =>
    executeInNewDbClient(
      (client) => sqlExecutor.command(client, sql, commandOptions),
      { ...options, ...commandOptions },
    ),
  batchCommand: (sqls, commandOptions) =>
    executeInNewDbClient(
      (client) => sqlExecutor.batchCommand(client, sqls, commandOptions),
      { ...options, ...commandOptions },
    ),
});

export const sqlExecutorInNewConnection = <
  ConnectionType extends Connection,
>(options: {
  driverType: ConnectionType['driverType'];
  connection: (context: AbortContext) => Promise<ConnectionType>;
}): SQLExecutor<InferTimeoutsFromConnection<ConnectionType>> => ({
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
}): SQLExecutor<InferTimeoutsFromConnection<ConnectionType>> => ({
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
