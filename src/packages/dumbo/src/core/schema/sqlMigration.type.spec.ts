import { describe, it } from 'vitest';
import { SQL } from '../sql';
import { sqlMigration } from './sqlMigration';

describe('typing migration hash mismatch options', () => {
  it('accepts reapplying a migration that ignores hash mismatches', () => {
    sqlMigration('app:counter', [SQL`SELECT 1`], {
      ignoreHashMismatch: true,
      reapplyOnHashMismatch: true,
    });
  });

  it('rejects reapplying a migration that does not ignore hash mismatches', () => {
    // @ts-expect-error reapplying requires ignoring hash mismatches
    sqlMigration('app:counter', [SQL`SELECT 1`], {
      reapplyOnHashMismatch: true,
    });
    sqlMigration('app:counter', [SQL`SELECT 1`], {
      ignoreHashMismatch: false,
      // @ts-expect-error reapplying requires ignoring hash mismatches
      reapplyOnHashMismatch: true,
    });
  });
});
