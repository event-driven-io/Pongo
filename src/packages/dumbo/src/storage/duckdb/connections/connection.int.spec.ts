import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { DumboError, SQL } from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

const withDeadline = { timeout: 30000 };

const databases = [
  { testName: 'in-memory', file: undefined },
  { testName: 'file', file: 'test.duckdb' },
];

const createTable = (pool: DuckDBPool) =>
  pool.execute.command(
    SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
  );

const readRows = async (pool: DuckDBPool) =>
  (await pool.execute.query(SQL`SELECT id, name FROM t ORDER BY id`)).rows;

const createTableWithRow = async (fileName: string) => {
  const pool = duckdbPool({ fileName });
  try {
    await pool.execute.command(
      SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
    );
    await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
  } finally {
    await pool.close();
  }
};

const isReadOnlyRefusal = (error: unknown) =>
  DumboError.isInstanceOf(error) && /read-only mode/.test(error.message);

describe('DuckDB connections', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  describe.each(databases)('duckdbPool with $testName database', ({ file }) => {
    let pool: DuckDBPool;

    beforeEach(() => {
      pool = duckdbPool({
        fileName: file ? path.join(directory, file) : ':memory:',
      });
    });

    afterEach(() => pool.close());

    it(
      'withConnection opens a connection that runs a query',
      withDeadline,
      async () => {
        const result = await pool.withConnection((connection) =>
          connection.execute.query(SQL`SELECT 1 AS one`),
        );

        assert.deepStrictEqual(result.rows, [{ one: 1 }]);
      },
    );

    it(
      'a connection command writes a row and reports its rowCount',
      withDeadline,
      async () => {
        await createTable(pool);

        const result = await pool.withConnection((connection) =>
          connection.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
        );

        assert.strictEqual(result.rowCount, 1);
        assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
      },
    );

    it(
      'a pool query reads rows with values as parameters and BIGINT as bigint',
      withDeadline,
      async () => {
        await createTable(pool);
        await pool.execute.command(
          SQL`INSERT INTO t VALUES (1, 'a'), (2, 'b')`,
        );

        const result = await pool.execute.query(
          SQL`SELECT id, name FROM t WHERE name = ${'a'} AND id = ${1n}`,
        );

        assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
      },
    );

    it(
      'a pool command writes a row and reports its rowCount',
      withDeadline,
      async () => {
        await createTable(pool);

        const result = await pool.execute.command(
          SQL`INSERT INTO t VALUES (${1n}, ${'a'})`,
        );

        assert.strictEqual(result.rowCount, 1);
        assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
      },
    );
  });

  describe('duckdbPool with read-only file database', () => {
    let pool: DuckDBPool;

    beforeEach(async () => {
      const fileName = path.join(directory, 'test.duckdb');
      await createTableWithRow(fileName);
      pool = duckdbPool({ fileName, readonly: true });
    });

    afterEach(() => pool.close());

    it(
      'withConnection opens a connection that runs a query',
      withDeadline,
      async () => {
        const result = await pool.withConnection((connection) =>
          connection.execute.query(SQL`SELECT 1 AS one`),
        );

        assert.deepStrictEqual(result.rows, [{ one: 1 }]);
      },
    );

    it(
      "a connection command is refused with DuckDB's read-only message",
      withDeadline,
      async () => {
        await assert.rejects(
          pool.withConnection((connection) =>
            connection.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`),
          ),
          isReadOnlyRefusal,
        );
      },
    );

    it(
      'a pool query reads rows with values as parameters and BIGINT as bigint',
      withDeadline,
      async () => {
        const result = await pool.execute.query(
          SQL`SELECT id, name FROM t WHERE name = ${'a'} AND id = ${1n}`,
        );

        assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
      },
    );

    it(
      "a pool command is refused with DuckDB's read-only message",
      withDeadline,
      async () => {
        await assert.rejects(
          pool.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`),
          isReadOnlyRefusal,
        );
      },
    );

    it('a query without values reads rows', withDeadline, async () => {
      const result = await pool.execute.query(SQL`SELECT id, name FROM t`);

      assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
    });
  });
});
