import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flattenQueryPlanNodes, SQL, type SQLExecutor } from '../../../core';
import { isPostgreSQLQueryPlan } from '../core';
import { pgPool, type PgPool } from '.';

describe('PostgreSQL query plans', () => {
  let database: SharedPostgreSQLDatabase;
  let pool: PgPool;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    pool = pgPool({ connectionString: database.connectionString });
    await pool.execute.command(
      SQL`CREATE TABLE explained (id TEXT PRIMARY KEY, value TEXT)`,
    );
    await pool.execute.command(
      SQL`INSERT INTO explained SELECT i::text, 'original' FROM generate_series(1, 5000) i`,
    );
    await pool.execute.command(SQL`ANALYZE explained`);
  });

  afterAll(async () => {
    await pool?.close();
    await database?.close();
  });

  const assertPlan = async (execute: SQLExecutor) => {
    const plan = await execute.explain(
      SQL`SELECT * FROM explained WHERE id = ${"'; DROP TABLE explained; --"}`,
    );
    expect(plan.lines.join('\n')).toContain('explained_pkey');
  };

  it('reports an index read backwards', async () => {
    const plan = await pool.execute.explain(
      SQL`SELECT * FROM explained ORDER BY id DESC LIMIT 1`,
    );

    expect(flattenQueryPlanNodes(plan.nodes)).toContainEqual(
      expect.objectContaining({
        operation: 'Index Scan',
        indexName: 'explained_pkey',
        scanDirection: 'Backward',
      }),
    );
  });

  it('explains a parameterized query through the pool', async () => {
    await assertPlan(pool.execute);
  });

  it('explains a query through a connection', async () => {
    await pool.withConnection(({ execute }) => assertPlan(execute));
  });

  it('explains a write without changing documents', async () => {
    await pool.execute.explain(SQL`DELETE FROM explained WHERE id = ${'1'}`);
    expect(
      (
        await pool.execute.query(
          SQL`SELECT value FROM explained WHERE id = ${'1'}`,
        )
      ).rows,
    ).toEqual([{ value: 'original' }]);
  });

  it('rejects multiple statements without executing a trailing write', async () => {
    const result = await pool.execute
      .explain(
        SQL`SELECT 1; UPDATE explained SET value = 'changed' WHERE id = '2'`,
      )
      .then(
        () => 'accepted',
        () => 'rejected',
      );
    expect(
      (
        await pool.execute.query(
          SQL`SELECT value FROM explained WHERE id = '2'`,
        )
      ).rows,
    ).toEqual([{ value: 'original' }]);
    expect(result).toBe('rejected');
  });

  it('accepts semicolons inside SQL strings and comments', async () => {
    expect(
      (
        await pool.execute.explain(
          SQL`SELECT '; DELETE FROM explained' /* ; */`,
        )
      ).lines,
    ).not.toEqual([]);
  });

  it.each([
    {
      name: 'ANALYZE keyword',
      sql: SQL`ANALYZE UPDATE explained SET value = 'changed' WHERE id = '4'`,
    },
    {
      name: 'ANALYZE option',
      sql: SQL`(ANALYZE TRUE) UPDATE explained SET value = 'changed' WHERE id = '5'`,
    },
  ])('rejects a $name that would execute the statement', async ({ sql }) => {
    const result = await pool.execute.explain(sql).then(
      () => 'accepted',
      () => 'rejected',
    );
    expect(
      (
        await pool.execute.query(
          SQL`SELECT value FROM explained WHERE id IN ('4', '5')`,
        )
      ).rows,
    ).toEqual([{ value: 'original' }, { value: 'original' }]);
    expect(result).toBe('rejected');
  });

  it('explains a query within the active transaction', async () => {
    await pool.withTransaction(async ({ execute }) => {
      await execute.command(
        SQL`CREATE TEMP TABLE transaction_explained (id TEXT)`,
      );
      const plan = await execute.explain(
        SQL`SELECT * FROM transaction_explained WHERE id = ${'one'}`,
      );
      expect(plan.lines.join('\n')).toContain('transaction_explained');
      await assertPlan(execute);
    });
  });

  it('rejects an already aborted query plan', async () => {
    const controller = new AbortController();
    controller.abort(new Error('explain aborted'));
    await expect(
      pool.execute.explain(SQL`SELECT * FROM explained`, {
        abort: { signal: controller.signal },
      }),
    ).rejects.toThrow('explain aborted');
  });

  it('returns a structured query plan without executing writes by default', async () => {
    const plan = await pool.execute.explain(
      SQL`DELETE FROM explained WHERE id = ${'1'}`,
    );

    expect(isPostgreSQLQueryPlan(plan)).toBe(true);
    expect(plan.dialect).toBe('PostgreSQL');
    expect(plan.nodes.length).toBeGreaterThan(0);
    expect(
      flattenQueryPlanNodes(plan.nodes).some(
        (node) => node.indexName === 'explained_pkey',
      ),
    ).toBe(true);
    expect(plan.executionTimeMS).toBeUndefined();
    expect(
      (
        await pool.execute.query(
          SQL`SELECT value FROM explained WHERE id = ${'1'}`,
        )
      ).rows,
    ).toEqual([{ value: 'original' }]);
  });

  it('supports PostgreSQL analyze and buffers options with strongly typed return', async () => {
    const plan = await pool.execute.explain(
      SQL`SELECT * FROM explained WHERE id = ${'1'}`,
      { analyze: true, buffers: true },
    );

    expect(plan.dialect).toBe('PostgreSQL');
    expect(typeof plan.planningTimeMS).toBe('number');
    expect(typeof plan.executionTimeMS).toBe('number');
    expect(plan.buffers?.total).toBeGreaterThan(0);
    expect(
      flattenQueryPlanNodes(plan.nodes).some(
        (node) => node.indexName === 'explained_pkey',
      ),
    ).toBe(true);
  });
});
