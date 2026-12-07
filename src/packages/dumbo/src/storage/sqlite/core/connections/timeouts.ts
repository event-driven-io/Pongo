import {
  InvalidOperationError,
  single,
  SQL,
  type SQLExecutor,
} from '../../../../core';
import type { SQLTimeouts } from '../../../../core';

export type SQLiteTimeouts = SQLTimeouts & {
  statementMS?: never;
  busyMS?: number | undefined;
};

export function validateSQLiteTimeouts(
  timeouts: SQLTimeouts | undefined,
): asserts timeouts is SQLiteTimeouts | undefined {
  for (const [name, value] of Object.entries(timeouts ?? {})) {
    if (value === undefined) continue;
    if (
      name !== 'busyMS' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 2147483647
    )
      throw new InvalidOperationError(
        `Unsupported SQLite timeout ${name}: ${value}`,
      );
  }
}

export const setSQLiteTimeouts = async (
  execute: SQLExecutor,
  timeouts: SQLTimeouts,
): Promise<() => Promise<void>> => {
  validateSQLiteTimeouts(timeouts);
  if (timeouts.busyMS === undefined) return () => Promise.resolve();
  const { timeout } = await single(
    execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
  );
  await execute.command(
    SQL`PRAGMA busy_timeout = ${SQL.plain(String(timeouts.busyMS))}`,
  );
  return async () => {
    await execute.command(
      SQL`PRAGMA busy_timeout = ${SQL.plain(String(timeout))}`,
    );
  };
};
