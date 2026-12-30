import assert from 'node:assert';
import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  DumboError,
  formatQueryPlan,
  InvalidOperationError,
  SQL,
} from '../../core';
import { duckdbPool, type DuckDBPool } from '../../duckdb';

describe('Explain on DuckDB', () => {
  let pool: DuckDBPool;

  beforeAll(async () => {
    pool = duckdbPool({ fileName: ':memory:' });
    await pool.execute.batchCommand([
      SQL`CREATE SCHEMA "my app"`,
      SQL`CREATE TABLE "my app"."all.users" (id INTEGER, name TEXT)`,
      SQL`INSERT INTO "my app"."all.users" VALUES (1, 'Ann')`,
    ]);
  });

  afterAll(() => pool.close());

  it('shows which table a query with parameters reads', async () => {
    const plan = await pool.execute.explain(
      SQL`SELECT name FROM "my app"."all.users" WHERE id = ${1} ORDER BY name`,
    );

    assert.strictEqual(plan.dialect, 'DuckDB');
    assert.match(formatQueryPlan(plan), /ORDER_BY.*SEQ_SCAN on all\.users/);
    assert.deepStrictEqual(plan.lines, [formatQueryPlan(plan)]);
  });

  it('refuses several statements and runs none of them', async () => {
    await assert.rejects(
      pool.execute.explain(SQL`SELECT 1; DELETE FROM "my app"."all.users"`),
      (error) =>
        DumboError.isInstanceOf(error, {
          errorType: InvalidOperationError.ErrorType,
        }),
    );

    const { rows } = await pool.execute.query(
      SQL`SELECT count(*) AS count FROM "my app"."all.users"`,
    );
    assert.deepStrictEqual(rows, [{ count: 1n }]);
  });

  it('does not run the explained statement', async () => {
    await pool.withTransaction(({ execute }) =>
      execute.explain(SQL`DELETE FROM "my app"."all.users"`),
    );

    const { rows } = await pool.execute.query(
      SQL`SELECT count(*) AS count FROM "my app"."all.users"`,
    );
    assert.deepStrictEqual(rows, [{ count: 1n }]);
  });
});
