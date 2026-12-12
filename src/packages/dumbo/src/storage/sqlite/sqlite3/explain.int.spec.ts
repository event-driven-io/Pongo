import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flattenQueryPlanNodes, SQL, type SQLExecutor } from '../../../core';
import { isSQLiteQueryPlan } from '../core';
import { sqlite3Pool, type Sqlite3Pool } from '.';

for (const storage of ['memory', 'file']) {
  describe(`SQLite ${storage} query plans`, () => {
    let pool: Sqlite3Pool;
    let directory: string;

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), 'dumbo-explain-'));
      pool = sqlite3Pool({
        fileName:
          storage === 'memory' ? ':memory:' : join(directory, 'test.db'),
      });
      await pool.execute.command(
        SQL`CREATE TABLE explained (id TEXT PRIMARY KEY, value TEXT)`,
      );
      await pool.execute.command(
        SQL`INSERT INTO explained VALUES (${'one'}, ${'original'})`,
      );
    });

    afterAll(async () => {
      await pool?.close();
      await rm(directory, { recursive: true, force: true });
    });

    const assertPlan = async (execute: SQLExecutor) => {
      const plan = await execute.explain(
        SQL`SELECT * FROM explained WHERE id = ${"'; DROP TABLE explained; --"}`,
      );
      expect(plan.lines.join('\n')).toContain('sqlite_autoindex_explained_1');
    };

    it('explains a parameterized query through the pool', async () => {
      await assertPlan(pool.execute);
    });

    it('explains a query through a connection', async () => {
      await pool.withConnection(({ execute }) => assertPlan(execute));
    });

    it('explains a write without changing documents', async () => {
      await pool.execute.explain(
        SQL`DELETE FROM explained WHERE id = ${'one'}`,
      );
      expect(
        (await pool.execute.query(SQL`SELECT value FROM explained`)).rows,
      ).toEqual([{ value: 'original' }]);
    });

    it('does not execute statements after the query being explained', async () => {
      await pool.execute.explain(
        SQL`SELECT 1; UPDATE explained SET value = 'changed'`,
      );
      expect(
        (await pool.execute.query(SQL`SELECT value FROM explained`)).rows,
      ).toEqual([{ value: 'original' }]);
    });

    it('explains a query within the active transaction', async () => {
      await pool.withTransaction(async ({ execute }) => {
        await execute.command(
          SQL`CREATE TEMP TABLE transaction_explained (id TEXT PRIMARY KEY)`,
        );
        const plan = await pool.execute.explain(
          SQL`SELECT * FROM transaction_explained WHERE id = ${'one'}`,
        );
        expect(plan.lines.join('\n')).toContain(
          'sqlite_autoindex_transaction_explained_1',
        );
        await assertPlan(execute);
        await execute.command(SQL`DROP TABLE transaction_explained`);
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

    it('returns a structured SQLite query plan with nodes and rows', async () => {
      const plan = await pool.execute.explain(
        SQL`DELETE FROM explained WHERE id = ${'one'}`,
      );

      expect(isSQLiteQueryPlan(plan)).toBe(true);
      expect(plan.dialect).toBe('SQLite');
      expect(plan.lines.length).toBeGreaterThan(0);
      expect(
        flattenQueryPlanNodes(plan.nodes).some(
          (node) => node.indexName === 'sqlite_autoindex_explained_1',
        ),
      ).toBe(true);
      expect(plan.rows.length).toBeGreaterThan(0);
      expect(
        (await pool.execute.query(SQL`SELECT value FROM explained`)).rows,
      ).toEqual([{ value: 'original' }]);
    });
  });
}
