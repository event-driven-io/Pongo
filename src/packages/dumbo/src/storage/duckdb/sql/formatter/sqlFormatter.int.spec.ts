import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { SQL, type SQLIn } from '../../../../core';
import { duckdbPool, type DuckDBPool } from '../../pool/pool';

describe('DuckDB SQL formatter', () => {
  let pool: DuckDBPool;

  beforeEach(async () => {
    pool = duckdbPool({ fileName: ':memory:' });
    await pool.execute.command(
      SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
    );
  });

  afterEach(() => pool.close());

  describe('array params', () => {
    it('one INSERT writes many rows from arrays', async () => {
      const at = new Date('2026-01-02T03:04:05.678Z');
      await pool.execute.command(
        SQL`CREATE TABLE readings (id INTEGER, sensor VARCHAR, taken TIMESTAMPTZ, value DOUBLE, total BIGINT, valid BOOLEAN, tags VARCHAR[], details JSON)`,
      );

      const inserted = await pool.execute.command(SQL`
    INSERT INTO readings
    SELECT unnest(${[1, 2]}), unnest(${[null, 'b']}), unnest(${[at, at]}), unnest(${[1, 2.5]}),
      unnest(${[1n, 9007199254740993n]}), unnest(${[true, false]}), unnest(${[['x'], ['y', 'z']]}), unnest(${[{ unit: 'C' }, null]})
  `);
      const result = await pool.execute.query(
        SQL`SELECT * FROM readings ORDER BY id`,
      );

      assert.strictEqual(inserted.rowCount, 2);
      assert.deepStrictEqual(result.rows, [
        {
          id: 1,
          sensor: null,
          taken: at,
          value: 1,
          total: 1n,
          valid: true,
          tags: ['x'],
          details: { unit: 'C' },
        },
        {
          id: 2,
          sensor: 'b',
          taken: at,
          value: 2.5,
          total: 9007199254740993n,
          valid: false,
          tags: ['y', 'z'],
          details: null,
        },
      ]);
    });

    const orderItems = [
      { sku: 'a', qty: 2, note: `it's "new", [x]` },
      { sku: 'b', tags: ['x', null] },
    ];

    it.each([
      { name: 'an array of objects', value: orderItems },
      { name: 'arrays of objects in an array', value: [orderItems, []] },
      { name: 'objects next to texts and numbers', value: ['x', 1, { a: 1 }] },
      { name: 'an array of objects with a null', value: [{ a: 1 }, null] },
      { name: 'an array of texts with a null', value: ['x', null] },
    ])(
      'a JSON column gives back $name as it was written',
      async ({ value }) => {
        await pool.execute.command(SQL`CREATE TABLE orders (items JSON)`);
        await pool.execute.command(SQL`INSERT INTO orders VALUES (${value})`);

        const { rows } = await pool.execute.query(
          SQL`SELECT items FROM orders`,
        );
        assert.deepStrictEqual(rows, [{ items: value }]);
      },
    );

    it.each([
      { name: 'every item set', value: [{ sku: 'a', qty: 2 }] },
      { name: 'a null item', value: [{ sku: 'a', qty: 2 }, null] },
    ])(
      'a STRUCT[] column takes an array of objects with $name',
      async ({ value }) => {
        await pool.execute.command(
          SQL`CREATE TABLE orders (items STRUCT(sku VARCHAR, qty INTEGER)[])`,
        );
        await pool.execute.command(SQL`INSERT INTO orders VALUES (${value})`);

        const { rows } = await pool.execute.query(
          SQL`SELECT items FROM orders`,
        );
        assert.deepStrictEqual(rows, [{ items: value }]);
      },
    );

    it('unnest writes an array of objects as one JSON value per row, with JSON null for a null', async () => {
      await pool.execute.command(SQL`CREATE TABLE details (value JSON)`);
      await pool.execute.command(
        SQL`INSERT INTO details SELECT unnest(${[{ a: 1 }, { b: 2 }]})`,
      );
      await pool.execute.command(
        SQL`INSERT INTO details SELECT unnest(${[{ c: 3 }, null]})`,
      );

      const { rows } = await pool.execute.query(
        SQL`SELECT value, value = 'null'::JSON AS is_json_null FROM details`,
      );
      assert.deepStrictEqual(rows, [
        { value: { a: 1 }, is_json_null: false },
        { value: { b: 2 }, is_json_null: false },
        { value: { c: 3 }, is_json_null: false },
        { value: null, is_json_null: true },
      ]);
    });
  });

  describe('SQL.in helper', () => {
    it('SQL.in finds rows by a list of objects', async () => {
      await pool.execute.command(SQL`CREATE TABLE details (value JSON)`);
      await pool.execute.command(SQL`INSERT INTO details VALUES (${{ a: 1 }})`);

      const { rowCount } = await pool.execute.query(
        SQL`SELECT 1 FROM details WHERE ${SQL.in('value', [{ a: 1 }, { b: 2 }])}`,
      );
      assert.strictEqual(rowCount, 1);
    });

    it('SQL.in finds rows by a list of values and none by an empty list', async () => {
      await pool.execute.command(
        SQL`INSERT INTO t VALUES (1, 'a'), (2, 'b'), (3, 'c')`,
      );
      const idsIn = async (condition: SQLIn) =>
        (
          await pool.execute.query<{ id: bigint }>(
            SQL`SELECT id FROM t WHERE ${condition} ORDER BY id`,
          )
        ).rows.map(({ id }) => id);

      assert.deepStrictEqual(await idsIn(SQL.in('id', [1, 3, 5_000_000_000])), [
        1n,
        3n,
      ]);
      assert.deepStrictEqual(await idsIn(SQL.in('id', [2n])), [2n]);
      assert.deepStrictEqual(await idsIn(SQL.in('name', ['b', null])), [2n]);
      assert.deepStrictEqual(await idsIn(SQL.in('id', [])), []);
    });

    it.each([
      { type: 'UUID', value: '6f1c1b1e-8f0a-4c43-9a39-0d8b0a5f5a11' },
      { type: 'TIMESTAMPTZ', value: new Date('2026-01-02T03:04:05.678Z') },
      { type: 'TIMESTAMP', value: '2026-01-02 03:04:05' },
      { type: 'DATE', value: '2026-01-02' },
      { type: 'DECIMAL(9, 2)', value: '12.50' },
      { type: 'DOUBLE', value: 1.5 },
      { type: 'BOOLEAN', value: true },
    ])('SQL.in finds rows by $type values', async ({ type, value }) => {
      await pool.execute.command(
        SQL`CREATE TABLE typed (value ${SQL.plain(type)})`,
      );
      await pool.execute.command(
        SQL`INSERT INTO typed VALUES (${value}), (NULL)`,
      );

      const { rowCount } = await pool.execute.query(
        SQL`SELECT 1 FROM typed WHERE ${SQL.in('value', [value])}`,
      );
      assert.strictEqual(rowCount, 1);
    });

    it('SQL.in finds rows by a list that mixes numbers and bigints', async () => {
      await pool.execute.command(
        SQL`CREATE TABLE totals (id BIGINT, value DOUBLE)`,
      );
      await pool.execute.command(
        SQL`INSERT INTO totals VALUES (1, 1.5), (${9007199254740993n}, 2), (3, 3)`,
      );

      const byId = await pool.execute.query(
        SQL`SELECT id FROM totals WHERE ${SQL.in('id', [1, 9007199254740993n])} ORDER BY id`,
      );
      assert.deepStrictEqual(byId.rows, [
        { id: 1n },
        { id: 9007199254740993n },
      ]);

      const byValue = await pool.execute.query(
        SQL`SELECT value FROM totals WHERE ${SQL.in('value', [1.5, 2n])} ORDER BY value`,
      );
      assert.deepStrictEqual(byValue.rows, [{ value: 1.5 }, { value: 2 }]);
    });

    it('SQL.in takes 200000 texts', async () => {
      await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'name-7')`);
      const names = Array.from(
        { length: 200_000 },
        (_, index) => `name-${index}`,
      );

      const { rowCount } = await pool.execute.query(
        SQL`SELECT id FROM t WHERE ${SQL.in('name', names)}`,
      );
      assert.strictEqual(rowCount, 1);
    });
  });
});
