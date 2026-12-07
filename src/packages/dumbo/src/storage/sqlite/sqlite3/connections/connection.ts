import sqlite3 from 'sqlite3';
import {
  validateSQLiteTimeouts,
  type SQLiteTimeouts,
} from '../../core/connections/timeouts';
import type { JSONSerializer } from '../../../../core';
import {
  BatchCommandNoChangesError,
  DumboError,
  SQL,
  tracer,
  type Connection,
  type QueryResult,
  type QueryResultRow,
  type SQLQueryOptions,
} from '../../../../core';
import type {
  SQLiteClient,
  SQLiteClientOrPoolClient,
  SQLiteDriverType,
  SQLiteFileNameOrConnectionString,
  SQLiteTransaction,
  SQLiteTransactionOptions,
} from '../../core';
import {
  DEFAULT_SQLITE_PRAGMA_OPTIONS,
  InMemorySQLiteDatabase,
  sqliteConnection,
  type BatchSQLiteCommandOptions,
  type SQLiteClientOptions,
  type SQLiteCommandOptions,
  type SQLiteParameters,
} from '../../core/connections';
import {
  buildConnectionPragmaStatements,
  buildDatabasePragmaStatements,
  mergePragmaOptions,
} from '../../core/connections/pragmas';
import { mapSqliteError } from '../../core/errors/errorMapper';
import { sqliteFormatter } from '../../core/sql/formatter';

export type SQLite3DriverType = SQLiteDriverType<'sqlite3'>;
export const SQLite3DriverType: SQLite3DriverType = 'SQLite:sqlite3';

export type ConnectionCheckResult =
  | { successful: true }
  | {
      successful: false;
      code: string | undefined;
      errorType: 'ConnectionRefused' | 'Authentication' | 'Unknown';
      error: unknown;
    };

const hasReturningClause = (sql: string): boolean => /\bRETURNING\b/i.test(sql);

// Real Error instances pass through untouched: `isSQLiteError` and
// `checkConnection` duck-type on the driver's `code` property, which a
// DumboError does not carry forward. A non-Error value never had a `code`,
// so wrapping it loses nothing.
const asRejectionError = (error: unknown): Error =>
  error instanceof Error ? error : new DumboError(String(error));

export type SQLite3Timeouts = SQLiteTimeouts;

export type SQLite3ClientOptions = {
  timeouts?: SQLite3Timeouts | undefined;
} & SQLiteClientOptions &
  SQLiteFileNameOrConnectionString;

export type SQLite3Client = SQLiteClientOrPoolClient<SQLite3Timeouts>;

export type SQLite3Connection<
  ClientType extends SQLiteClientOrPoolClient =
    SQLiteClientOrPoolClient<SQLite3Timeouts>,
> = Connection<
  SQLite3Connection,
  SQLite3DriverType,
  ClientType,
  SQLiteTransaction<
    SQLite3Connection,
    SQLiteTransactionOptions<SQLite3Timeouts>
  >,
  SQLite3ConnectionOptions
>;

export type SQLite3ConnectionOptions = SQLiteClientOptions & {
  driverType?: SQLite3DriverType;
  timeouts?: SQLite3Timeouts | undefined;
  transactionOptions?: SQLiteTransactionOptions<SQLite3Timeouts>;
} & ((SQLite3ClientOptions & { client?: never }) | { client: SQLite3Client });

const applyPragma = (
  database: sqlite3.Database,
  pragma: string,
  value: string | number,
) => {
  return new Promise<void>((resolve, reject) => {
    database.run(`PRAGMA ${pragma} = ${value};`, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
};

const queryPragma = (
  database: sqlite3.Database,
  pragma: string,
): Promise<string> =>
  new Promise((resolve, reject) => {
    database.get(
      `PRAGMA ${pragma};`,
      (err: Error | null, row: { [key: string]: string } | null) => {
        if (err) reject(err);
        else resolve(row?.[pragma] ?? '');
      },
    );
  });

const applyPragmas = (
  database: sqlite3.Database,
  pragmas: Array<{ pragma: string; value: string | number }>,
) =>
  pragmas.reduce(
    (promise, { pragma, value }) =>
      promise.then(() => applyPragma(database, pragma, value)),
    Promise.resolve(),
  );

export const sqlite3Client = (
  options: SQLite3ClientOptions & {
    serializer: JSONSerializer;
  },
): SQLiteClient<SQLite3Timeouts> => {
  validateSQLiteTimeouts(options.timeouts);
  let db: sqlite3.Database;

  let isClosed = false;

  const { serializer } = options;

  const connectionString =
    options.fileName ?? options.connectionString ?? InMemorySQLiteDatabase;

  const finalPragmas = mergePragmaOptions(
    String(connectionString),
    options.pragmaOptions,
  );

  if (options.timeouts?.busyMS !== undefined)
    finalPragmas.busy_timeout = options.timeouts.busyMS;

  const connectionPragmas = buildConnectionPragmaStatements(finalPragmas);

  const connect: () => Promise<void> = () =>
    db
      ? Promise.resolve()
      : new Promise((resolve, reject) => {
          try {
            db = new sqlite3.Database(
              connectionString,
              sqlite3.OPEN_URI | sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE,
              (err) => {
                if (err) {
                  reject(err);
                  return;
                }

                const busyTimeout =
                  finalPragmas.busy_timeout ??
                  DEFAULT_SQLITE_PRAGMA_OPTIONS.busy_timeout!;

                db.configure('busyTimeout', busyTimeout);

                applyPragmas(
                  db,
                  connectionPragmas.filter((p) => p.pragma !== 'busy_timeout'),
                )
                  .then(async () => {
                    if (options.skipDatabasePragmas) return;

                    const databasePragmas =
                      buildDatabasePragmaStatements(finalPragmas);
                    for (const { pragma, value } of databasePragmas) {
                      const current = await queryPragma(db, pragma);
                      if (
                        current.toUpperCase() !== String(value).toUpperCase()
                      ) {
                        await applyPragma(db, pragma, value);
                      }
                    }
                  })
                  .then(() => resolve())
                  .catch(reject);
              },
            );

            // Apply connection-level pragmas first (busy_timeout is first)
          } catch (error) {
            reject(asRejectionError(error));
          }
        });

  const executeQuery = <T>(
    sql: string,
    params?: SQLiteParameters[],
  ): Promise<T[]> =>
    new Promise((resolve, reject) => {
      try {
        db.all(sql, params ?? [], (err: Error | null, result: T[]) => {
          if (err) {
            reject(err);
            return;
          }

          resolve(result);
        });
      } catch (error) {
        reject(asRejectionError(error));
      }
    });

  const executeCommand = <Result extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: SQLiteParameters[],
    options?: SQLiteCommandOptions<SQLite3Timeouts>,
  ): Promise<QueryResult<Result>> =>
    new Promise((resolve, reject) => {
      try {
        if (options?.ignoreChangesCount === true) {
          db.run(
            sql,
            params ?? [],
            function (err: Error | null, rows: Result[]) {
              if (err) {
                reject(err);
                return;
              }
              resolve({
                rowCount: 0,
                rows: rows ?? [],
              });
            },
          );
          return;
        }

        if (hasReturningClause(sql)) {
          db.all(sql, params ?? [], (err, rows: Result[]) => {
            if (err) return reject(err);
            resolve({ rowCount: rows.length, rows });
          });
          return;
        }

        // OD: 2026-01-21
        // This is needed as SQLite does not return changes count properly
        // We need to query it separately with SELECT changes()
        // This may be fixed eventually in sqlite3 library as Node.js team did here:
        // https://github.com/nodejs/node/issues/57344
        // But for now, we do it manually, as a workaround
        // We also serialize it to avoid race conditions
        db.serialize(() => {
          let hasFailed = false;
          let resultRows: Result[] = [];

          db.all(sql, params ?? [], (err, rows: Result[]) => {
            if (err) {
              hasFailed = true;
              return reject(err);
            }
            resultRows = rows;
          });

          db.get(
            'SELECT changes() as changes',
            (err, row: { changes: number } | null) => {
              // If the first query failed, we exit immediately.
              // The promise is already rejected; we don't want to touch it.
              if (hasFailed) return;

              if (err) return reject(err);

              resolve({
                rowCount: row?.changes ?? 0,
                rows: resultRows,
              });
            },
          );
        });
      } catch (error) {
        reject(asRejectionError(error));
      }
    });

  let pendingOperations = Promise.resolve();
  const executeBatch = <Result extends QueryResultRow = QueryResultRow>(
    sqls: SQL[],
    kind: 'query' | 'command',
    options?: BatchSQLiteCommandOptions<SQLite3Timeouts>,
  ): Promise<QueryResult<Result>[]> => {
    const timeouts = options?.timeouts;
    const result = pendingOperations
      .then(async () => {
        validateSQLiteTimeouts(timeouts);
        let previous: number | undefined;
        if (timeouts?.busyMS !== undefined) {
          const [row] = await executeQuery<{ timeout: number }>(
            'PRAGMA busy_timeout',
          );
          previous = row!.timeout;
          await applyPragma(db, 'busy_timeout', timeouts.busyMS);
        }
        const results: QueryResult<Result>[] = [];
        try {
          for (const [index, sql] of sqls.entries()) {
            const { query, params } = sqliteFormatter.format(sql, {
              serializer,
            });
            const result =
              kind === 'query'
                ? await executeQuery<Result>(
                    query,
                    params as SQLiteParameters[],
                  ).then((rows) => ({ rowCount: rows.length, rows }))
                : await executeCommand<Result>(
                    query,
                    params as SQLiteParameters[],
                    options,
                  );
            results.push(result);
            if (
              kind === 'command' &&
              options?.assertChanges &&
              (result.rowCount ?? 0) === 0
            )
              throw new BatchCommandNoChangesError(index);
          }
        } catch (error) {
          if (previous !== undefined) {
            try {
              await applyPragma(db, 'busy_timeout', previous);
            } catch (restoreError) {
              tracer.warn('db:sql:timeouts:restore:error', {
                error: restoreError,
              });
            }
          }
          throw error;
        }
        if (previous !== undefined)
          await applyPragma(db, 'busy_timeout', previous);
        return results;
      })
      .catch((error: unknown) => {
        throw mapSqliteError(error);
      });
    pendingOperations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const client: SQLiteClient<SQLite3Timeouts> = {
    connect,
    close: async (): Promise<void> => {
      if (isClosed) {
        return;
      }
      isClosed = true;
      await pendingOperations;
      if (db) {
        try {
          await new Promise<void>((resolve, reject) => {
            db.close((err: Error | null) => {
              if (err) {
                reject(err);
                return;
              }
              resolve();
            });
          });
        } catch (error) {
          throw mapSqliteError(error);
        }
      }
    },
    query: async <Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: SQLQueryOptions<SQLite3Timeouts>,
    ) => (await executeBatch<Result>([sql], 'query', options))[0]!,
    batchQuery: <Result extends QueryResultRow = QueryResultRow>(
      sqls: SQL[],
      options?: SQLQueryOptions<SQLite3Timeouts>,
    ) => executeBatch<Result>(sqls, 'query', options),
    command: async <Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: SQLiteCommandOptions<SQLite3Timeouts>,
    ) => (await executeBatch<Result>([sql], 'command', options))[0]!,
    batchCommand: <Result extends QueryResultRow = QueryResultRow>(
      sqls: SQL[],
      options?: BatchSQLiteCommandOptions<SQLite3Timeouts>,
    ) => executeBatch<Result>(sqls, 'command', options),
  };
  return client;
};

export const checkConnection = async (
  fileName: string,
  serializer: JSONSerializer,
): Promise<ConnectionCheckResult> => {
  const client = sqlite3Client({
    fileName,
    serializer,
  });

  try {
    await client.query(SQL`SELECT 1`);
    return { successful: true };
  } catch (error) {
    const code =
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : undefined;

    return {
      successful: false,
      errorType:
        code === 'SQLITE_CANTOPEN'
          ? 'ConnectionRefused'
          : code === 'SQLITE_AUTH'
            ? 'Authentication'
            : 'Unknown',
      code,
      error,
    };
  } finally {
    await client.close();
  }
};

export const sqlite3Connection = (
  options: SQLite3ConnectionOptions & { serializer: JSONSerializer },
) => {
  validateSQLiteTimeouts(options.timeouts);
  return sqliteConnection<SQLite3Connection, SQLite3ConnectionOptions>({
    type: 'Client',
    driverType: SQLite3DriverType,
    sqliteClientFactory: (connectionOptions) =>
      'client' in connectionOptions && connectionOptions.client
        ? connectionOptions.client
        : sqlite3Client({
            ...connectionOptions,
            serializer: options.serializer,
          }),
    connectionOptions: options,
    serializer: options.serializer,
  });
};
