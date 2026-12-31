import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { BatchCommandNoChangesError, SQL } from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

describe('DuckDB commands with RETURNING', () => {
  let pool: DuckDBPool;

  beforeEach(async () => {
    pool = duckdbPool({ fileName: ':memory:' });
    await pool.execute.command(
      SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
    );
  });

  afterEach(() => pool.close());

  it('a command with RETURNING gives the returned rows and their count', async () => {
    const [inserted] = await pool.execute.batchCommand(
      [SQL`INSERT INTO t VALUES (1, 'a'), (2, 'b') RETURNING id`],
      { assertChanges: true },
    );
    const updated = await pool.execute.command(
      SQL`UPDATE t SET name = 'c' WHERE id = 1 RETURNING name`,
    );

    assert.deepStrictEqual(inserted?.rows, [{ id: 1n }, { id: 2n }]);
    assert.strictEqual(inserted?.rowCount, 2);
    assert.deepStrictEqual(updated.rows, [{ name: 'c' }]);
    assert.strictEqual(updated.rowCount, 1);
  });

  it('a command with RETURNING that changes nothing fails assertChanges', async () => {
    await assert.rejects(
      pool.execute.batchCommand(
        [SQL`UPDATE t SET name = 'c' WHERE id = 1 RETURNING name`],
        { assertChanges: true },
      ),
      (error) => error instanceof BatchCommandNoChangesError,
    );
  });
});
