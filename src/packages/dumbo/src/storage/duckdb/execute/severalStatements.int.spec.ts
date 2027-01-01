import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { SQL } from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

const withDeadline = { timeout: 30000 };

const databases = [
  { testName: 'in-memory', file: undefined },
  { testName: 'file', file: 'test.duckdb' },
];

const readRows = async (pool: DuckDBPool) =>
  (await pool.execute.query(SQL`SELECT id, name FROM t ORDER BY id`)).rows;

describe('DuckDB SQL with several statements', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  describe.each(databases)('with $testName database', ({ file }) => {
    let pool: DuckDBPool;

    beforeEach(() => {
      pool = duckdbPool({
        fileName: file ? path.join(directory, file) : ':memory:',
      });
    });

    afterEach(() => pool.close());

    it(
      'a command without values runs several statements',
      withDeadline,
      async () => {
        await pool.execute.command(
          SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR); INSERT INTO t VALUES (1, 'a'); INSERT INTO t VALUES (2, 'b')`,
        );

        assert.deepStrictEqual(await readRows(pool), [
          { id: 1n, name: 'a' },
          { id: 2n, name: 'b' },
        ]);
      },
    );

    it('several statements in one SQL give the result of the last one, and all of them run', async () => {
      await pool.execute.command(
        SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
      );
      const queried = await pool.execute.query(
        SQL`INSERT INTO t VALUES (1, 'a;b'); SELECT id FROM t; SELECT name FROM t; -- done`,
      );
      const changed = await pool.execute.command(
        SQL`INSERT INTO t VALUES (2, 'b'); UPDATE t SET name = 'c'`,
      );

      assert.deepStrictEqual(queried.rows, [{ name: 'a;b' }]);
      assert.strictEqual(changed.rowCount, 2);
    });
  });
});
