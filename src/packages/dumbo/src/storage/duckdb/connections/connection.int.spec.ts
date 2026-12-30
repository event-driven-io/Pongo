import assert from 'node:assert';
import { afterEach, beforeEach, it } from 'vitest';
import {
  BatchCommandNoChangesError,
  DumboError,
  InvalidOperationError,
  SerializationError,
  SQL,
  type SQLIn,
} from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';
import type { DuckDBTransaction } from './connection';

let pool: DuckDBPool;

beforeEach(async () => {
  pool = duckdbPool({ fileName: ':memory:' });
  await pool.execute.command(
    SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
  );
});

afterEach(async () => {
  await pool.close();
});

it('a COMMIT refused for a duplicate key rejects with the commit error and leaves the connection usable', async () => {
  const first = await pool.connection();
  const second = await pool.connection();

  try {
    let secondInserted!: () => void;
    const hasSecondInserted = new Promise<void>(
      (resolve) => (secondInserted = resolve),
    );
    let firstCommitted!: () => void;
    const hasFirstCommitted = new Promise<void>(
      (resolve) => (firstCommitted = resolve),
    );

    const secondTransaction = second.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'b')`);
      secondInserted();
      await hasFirstCommitted;
    });

    await hasSecondInserted;
    await first.withTransaction((transaction) =>
      transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
    );
    firstCommitted();

    await assert.rejects(
      secondTransaction,
      (error) =>
        DumboError.isInstanceOf(error) &&
        error.message.includes('Failed to commit'),
    );

    const afterCommitFailure = await second.execute.query(
      SQL`SELECT id, name FROM t`,
    );
    assert.deepStrictEqual(afterCommitFailure.rows, [{ id: 1n, name: 'a' }]);
  } finally {
    await first.close();
    await second.close();
  }
});

it('a handler error is kept when its ROLLBACK fails', async () => {
  await assert.rejects(
    pool.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
      await transaction.execute.command(SQL`ROLLBACK`);
      throw new Error('read failed');
    }),
    (error) => error instanceof Error && error.message === 'read failed',
  );

  const result = await pool.execute.query(SQL`SELECT id FROM t`);
  assert.deepStrictEqual(result.rows, []);
});

it('a read-only transaction refuses a write', async () => {
  await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
  let readInTransaction: unknown;

  await assert.rejects(
    pool.withTransaction(
      async (transaction) => {
        readInTransaction = (
          await transaction.execute.query(SQL`SELECT id, name FROM t`)
        ).rows;
        await transaction.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`);
      },
      { readonly: true },
    ),
    (error) =>
      DumboError.isInstanceOf(error) &&
      error.message.includes('read-only mode'),
  );

  assert.deepStrictEqual(readInTransaction, [{ id: 1n, name: 'a' }]);
  const result = await pool.execute.query(SQL`SELECT id FROM t`);
  assert.deepStrictEqual(result.rows, [{ id: 1n }]);
});

it('a nested transaction is refused without allowNestedTransactions', async () => {
  await assert.rejects(
    pool.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
      await transaction.withTransaction((nested) =>
        nested.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`),
      );
    }),
    (error) =>
      DumboError.isInstanceOf(error, {
        errorType: InvalidOperationError.ErrorType,
      }),
  );

  const result = await pool.execute.query(SQL`SELECT id FROM t`);
  assert.deepStrictEqual(result.rows, []);
});

it('a nested transaction with allowNestedTransactions runs inside the outer one', async () => {
  await pool.withTransaction(
    async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
      await transaction.withTransaction((nested) =>
        nested.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`),
      );
    },
    { allowNestedTransactions: true },
  );

  await assert.rejects(
    pool.withTransaction(
      async (transaction) => {
        await transaction.withTransaction((nested) =>
          nested.execute.command(SQL`INSERT INTO t VALUES (3, 'c')`),
        );
        throw new Error('outer failed');
      },
      { allowNestedTransactions: true },
    ),
    /outer failed/,
  );

  const result = await pool.execute.query(SQL`SELECT id FROM t ORDER BY id`);
  assert.deepStrictEqual(result.rows, [{ id: 1n }, { id: 2n }]);
});

it('the later of two transactions updating one row gets SerializationError and succeeds when run again', async () => {
  await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
  const append = (suffix: string) => (transaction: DuckDBTransaction) =>
    transaction.execute.command(
      SQL`UPDATE t SET name = name || ${suffix} WHERE id = 1`,
    );

  await pool.withTransaction(async (first) => {
    await append('b')(first);

    await assert.rejects(pool.withTransaction(append('c')), (error) =>
      DumboError.isInstanceOf(error, {
        errorType: SerializationError.ErrorType,
      }),
    );
  });
  await pool.withTransaction(append('c'));

  const result = await pool.execute.query(SQL`SELECT name FROM t`);
  assert.deepStrictEqual(result.rows, [{ name: 'abc' }]);
});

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

it('query results hold plain JavaScript values', async () => {
  const result = await pool.execute.query(SQL`
    SELECT
      TIMESTAMP '2026-01-02 03:04:05.678' AS "timestamp",
      TIMESTAMPTZ '2026-01-02 03:04:05.678+02' AS "timestamptz",
      DATE '2026-01-02' AS "date",
      TIME '03:04:05' AS "time",
      1234567890123456.78::DECIMAL(18, 2) AS "decimal",
      '18b04b27-73bd-4500-8b96-733d32a7952b'::UUID AS "uuid",
      '{"name":"Ann","tags":["a"]}'::JSON AS "json",
      [1.50, 2.25]::DECIMAL(4, 2)[] AS "list",
      {'price': 1.50::DECIMAL(4, 2)} AS "struct",
      42 AS "integer",
      42::BIGINT AS "bigint",
      NULL::JSON AS "nothing"
  `);

  assert.deepStrictEqual(result.rows, [
    {
      timestamp: new Date('2026-01-02T03:04:05.678Z'),
      timestamptz: new Date('2026-01-02T01:04:05.678Z'),
      date: new Date('2026-01-02T00:00:00.000Z'),
      time: '03:04:05',
      decimal: '1234567890123456.78',
      uuid: '18b04b27-73bd-4500-8b96-733d32a7952b',
      json: { name: 'Ann', tags: ['a'] },
      list: ['1.50', '2.25'],
      struct: { price: '1.50' },
      integer: 42,
      bigint: 42n,
      nothing: null,
    },
  ]);
});

it('a stored date is read back as the same date', async () => {
  const at = new Date('2026-01-02T03:04:05.678Z');
  await pool.execute.command(
    SQL`CREATE TABLE events (happened TIMESTAMP, happened_tz TIMESTAMPTZ)`,
  );

  await pool.execute.command(SQL`INSERT INTO events VALUES (${at}, ${at})`);
  const result = await pool.execute.query(
    SQL`SELECT happened, happened_tz FROM events WHERE happened = ${at} AND happened_tz = ${at}`,
  );

  assert.deepStrictEqual(result.rows, [{ happened: at, happened_tz: at }]);
});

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
])('a JSON column gives back $name as it was written', async ({ value }) => {
  await pool.execute.command(SQL`CREATE TABLE orders (items JSON)`);
  await pool.execute.command(SQL`INSERT INTO orders VALUES (${value})`);

  const { rows } = await pool.execute.query(SQL`SELECT items FROM orders`);
  assert.deepStrictEqual(rows, [{ items: value }]);
});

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

    const { rows } = await pool.execute.query(SQL`SELECT items FROM orders`);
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

it('SQL.in finds rows by a list of objects', async () => {
  await pool.execute.command(SQL`CREATE TABLE details (value JSON)`);
  await pool.execute.command(SQL`INSERT INTO details VALUES (${{ a: 1 }})`);

  const { rowCount } = await pool.execute.query(
    SQL`SELECT 1 FROM details WHERE ${SQL.in('value', [{ a: 1 }, { b: 2 }])}`,
  );
  assert.strictEqual(rowCount, 1);
});

it('several statements in one SQL give the result of the last one, and all of them run', async () => {
  const queried = await pool.execute.query(
    SQL`INSERT INTO t VALUES (1, 'a;b'); SELECT id FROM t; SELECT name FROM t; -- done`,
  );
  const changed = await pool.execute.command(
    SQL`INSERT INTO t VALUES (2, 'b'); UPDATE t SET name = 'c'`,
  );

  assert.deepStrictEqual(queried.rows, [{ name: 'a;b' }]);
  assert.strictEqual(changed.rowCount, 2);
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
  await pool.execute.command(SQL`INSERT INTO typed VALUES (${value}), (NULL)`);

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
  assert.deepStrictEqual(byId.rows, [{ id: 1n }, { id: 9007199254740993n }]);

  const byValue = await pool.execute.query(
    SQL`SELECT value FROM totals WHERE ${SQL.in('value', [1.5, 2n])} ORDER BY value`,
  );
  assert.deepStrictEqual(byValue.rows, [{ value: 1.5 }, { value: 2 }]);
});

it('SQL.in takes 200000 texts', async () => {
  await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'name-7')`);
  const names = Array.from({ length: 200_000 }, (_, index) => `name-${index}`);

  const { rowCount } = await pool.execute.query(
    SQL`SELECT id FROM t WHERE ${SQL.in('name', names)}`,
  );
  assert.strictEqual(rowCount, 1);
});

it('rows from the native appender commit and roll back with the transaction', async () => {
  const append = (id: bigint) => async (transaction: DuckDBTransaction) => {
    const client = await transaction.connection.open();
    const appender = await client.createAppender('t');
    appender.appendBigInt(id);
    appender.appendVarchar('appended');
    appender.endRow();
    appender.closeSync();
  };

  await pool.withTransaction(append(1n));
  await assert.rejects(
    pool.withTransaction(async (transaction) => {
      await append(2n)(transaction);
      throw new Error('handler failed');
    }),
    /handler failed/,
  );

  const result = await pool.execute.query(SQL`SELECT * FROM t`);
  assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'appended' }]);
});

it.each([
  {
    failure: 'a failed statement',
    fail: ({ execute }: DuckDBTransaction) =>
      execute.query(SQL`SELECT 'x'::INTEGER`),
  },
  {
    failure: 'a failed native appender',
    fail: async ({ connection }: DuckDBTransaction) => {
      const client = await connection.open();
      const appender = await client.createAppender('t');
      appender.appendBigInt(1n);
      appender.appendVarchar('duplicate');
      appender.endRow();
      appender.closeSync();
    },
  },
])('refuses to commit when the handler catches $failure', async ({ fail }) => {
  await assert.rejects(
    pool.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
      await assert.rejects(async () => fail(transaction));
    }),
    {
      errorType: InvalidOperationError.ErrorType,
      message: /rolled back because a statement in it failed/,
    },
  );

  assert.deepStrictEqual(
    (await pool.execute.query(SQL`SELECT id FROM t`)).rows,
    [],
  );
  await pool.withTransaction(({ execute }) =>
    execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
  );
  assert.deepStrictEqual(
    (await pool.execute.query(SQL`SELECT id FROM t`)).rows,
    [{ id: 1n }],
  );
});
