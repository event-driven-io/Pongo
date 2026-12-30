import assert from 'node:assert';
import { describe, it } from 'vitest';
import { DumboError, SQL } from '../../core';
import { duckdbPool } from '../../duckdb';
import { streamTests } from '../streamTests';

describe('DuckDB', () => {
  streamTests({
    open: () => {
      const pool = duckdbPool({ fileName: ':memory:', maxConnections: 2 });
      return Promise.resolve({ pool, close: () => pool.close() });
    },
  });

  it('streams the same values as query for every converted type', async () => {
    const pool = duckdbPool({ fileName: ':memory:' });
    const sql = SQL`SELECT 1::BIGINT AS big, 1.50::DECIMAL(9, 2) AS price,
      '{"city":"Oslo"}'::JSON AS profile, NULL::JSON AS nothing,
      TIMESTAMPTZ '2026-01-02 03:04:05Z' AS taken, TIME '03:04:05' AS at, [1, 2] AS list`;
    try {
      const streamed = [];
      for await (const rows of pool.execute.stream(sql)) streamed.push(...rows);

      assert.deepStrictEqual(streamed, (await pool.execute.query(sql)).rows);
    } finally {
      await pool.close();
    }
  });

  it('rejects when a later row fails and keeps the pool usable', async () => {
    const pool = duckdbPool({ fileName: ':memory:', maxConnections: 1 });
    let read = 0;
    try {
      await assert.rejects(
        async () => {
          for await (const rows of pool.execute.stream(
            SQL`SELECT CASE WHEN range = 2900000 THEN error('late failure') ELSE range END AS n FROM range(3000000)`,
          ))
            read += rows.length;
        },
        (error) =>
          DumboError.isInstanceOf(error) && /late failure/.test(error.message),
      );
      assert.ok(read > 0);
      await pool.execute.query(SQL`SELECT 1`);
    } finally {
      await pool.close();
    }
  });
});
