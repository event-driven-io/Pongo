import type { JSONSerializer } from '../../../../core';
import {
  DataError,
  rejectSQLTimeouts,
  SQL,
  sqlExecutor,
  tracer,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
  type DbClientTransactionContext,
  type InferDbClientFromConnection,
  type OutermostDatabaseTransaction,
} from '../../../../core';
import { sqliteSQLExecutor } from '../../core/execute';
import type {
  AnySQLiteConnection,
  SQLiteClientOrPoolClient,
} from '../connections';

export type SQLiteTransaction<
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
  TransactionOptions extends SQLiteTransactionOptions =
    SQLiteTransactionOptions,
> = DatabaseTransaction<ConnectionType, TransactionOptions>;

export type SQLiteTransactionMode = 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE';

const sqliteTransactionModes: readonly string[] = [
  'DEFERRED',
  'IMMEDIATE',
  'EXCLUSIVE',
] satisfies SQLiteTransactionMode[];

export type SQLiteTransactionOptions = DatabaseTransactionOptions & {
  mode?: SQLiteTransactionMode;
  useSavepoints?: boolean;
};

export const sqliteTransaction =
  <ConnectionType extends AnySQLiteConnection = AnySQLiteConnection>(
    driverType: ConnectionType['driverType'],
    connection: () => ConnectionType,
    serializer: JSONSerializer,
  ) =>
  ({
    getClient,
    options,
  }: DbClientTransactionContext<
    InferDbClientFromConnection<ConnectionType>,
    SQLiteTransactionOptions
  >): OutermostDatabaseTransaction<
    ConnectionType,
    SQLiteTransactionOptions
  > => {
    const command = async (sql: SQL) => {
      const client = (await getClient()) as SQLiteClientOrPoolClient;
      await client.command(sql);
    };
    const savepointName = (level: number) =>
      SQL`transaction${SQL.plain(level.toString())}`;

    return {
      driverType,
      connection: connection(),
      execute: sqlExecutor(sqliteSQLExecutor(driverType, serializer), {
        connect: getClient,
      }),
      begin: async () => {
        rejectSQLTimeouts(options.timeouts);
        const mode = options.mode ?? 'IMMEDIATE';
        if (!sqliteTransactionModes.includes(mode))
          throw new DataError(`Unknown SQLite transaction mode: ${mode}`);
        await command(SQL`BEGIN ${SQL.plain(mode)} TRANSACTION`);
      },
      commit: async () => {
        try {
          await command(SQL`COMMIT`);
        } catch (commitError) {
          await command(SQL`ROLLBACK`).catch((error: unknown) =>
            tracer.warn('db:transaction:rollback:error', { error }),
          );
          throw commitError;
        }
      },
      rollback: () => command(SQL`ROLLBACK`),
      savepoint: (level) => command(SQL`SAVEPOINT ${savepointName(level)}`),
      releaseSavepoint: (level) =>
        command(SQL`RELEASE ${savepointName(level)}`),
      rollbackToSavepoint: (level) =>
        command(SQL`ROLLBACK TO ${savepointName(level)}`),
    };
  };
