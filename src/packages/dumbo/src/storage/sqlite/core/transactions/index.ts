import {
  DataError,
  rejectSQLTimeouts,
  SQL,
  tracer,
  type DatabaseTransaction,
  type DatabaseTransactionOptions,
} from '../../../../core';
import type { AnySQLiteConnection } from '../connections';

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

export const sqliteTransaction = <
  ConnectionType extends AnySQLiteConnection = AnySQLiteConnection,
>(
  { execute }: ConnectionType,
  options: SQLiteTransactionOptions,
) => {
  const command = async (sql: SQL) => {
    await execute.command(sql);
  };

  return {
    execute,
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
    savepoint: (level: number) => {
      const name = SQL`transaction${SQL.plain(level.toString())}`;
      return {
        begin: () => command(SQL`SAVEPOINT ${name}`),
        commit: () => command(SQL`RELEASE ${name}`),
        rollback: () => command(SQL`ROLLBACK TO ${name}`),
      };
    },
  };
};
