import { InvalidOperationError, type SQLTimeouts } from '../../../../core';

export type SQLiteTimeouts = Pick<SQLTimeouts, 'busyMS'>;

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
