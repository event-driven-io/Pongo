import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { SQL } from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

describe('DuckDB result values', () => {
  let pool: DuckDBPool;

  beforeEach(() => {
    pool = duckdbPool({ fileName: ':memory:' });
  });

  afterEach(() => pool.close());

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
});
