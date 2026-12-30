import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'node:assert';
import pg from 'pg';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { DataError, DumboError, SQL } from '../../../../core';
import { streamTests } from '../../../streamTests';
import { pgPool, type PgNativePool } from '../connections';

describe('PostgreSQL', () => {
  streamTests({
    open: async () => {
      const database = await sharedPostgreSQLDatabase();
      const pool = pgPool({ connectionString: database.connectionString });
      return {
        pool,
        close: async () => {
          await pool.close();
          await database.close();
        },
      };
    },
  });

  describe('stream on one connection', () => {
    let database: SharedPostgreSQLDatabase;
    let nativePool: pg.Pool;
    let pool: PgNativePool;

    const numbers = SQL`SELECT n FROM generate_series(1, 5000) AS n`;

    beforeAll(async () => {
      database = await sharedPostgreSQLDatabase();
      nativePool = new pg.Pool({
        connectionString: database.connectionString,
        max: 1,
      });
      nativePool.on('connect', (client) => client.on('error', () => {}));
      pool = pgPool({
        connectionString: database.connectionString,
        pool: nativePool,
      });
    });

    afterAll(async () => {
      await pool.close();
      await nativePool.end();
      await database.close();
    });

    const settings = async () =>
      (
        await pool.execute.query(
          SQL`SELECT current_setting('statement_timeout') AS timeout,
            (SELECT count(*)::int FROM pg_cursors) AS cursors,
            now() = statement_timestamp() AS outside_transaction`,
        )
      ).rows;

    const clean = [{ timeout: '0', cursors: 0, outside_transaction: true }];

    it('reads the rows from the database in parts', async () => {
      const stream = pool.execute.stream<{ n: number }>(
        SQL`SELECT 100 / (4000 - n) AS n FROM generate_series(1, 5000) AS n`,
      );
      let read = 0;

      await assert.rejects(
        async () => {
          for await (const rows of stream) read += rows.length;
        },
        (error) =>
          DumboError.isInstanceOf(error, { errorType: DataError.ErrorType }),
      );

      assert.strictEqual(read, 3000);
      assert.deepStrictEqual(await settings(), clean);
    });

    it('leaves no cursor, transaction or timeout behind', async () => {
      for await (const _ of pool.execute.stream(numbers, {
        timeouts: { statementMS: 5000 },
      }))
        break;
      assert.deepStrictEqual(await settings(), clean);

      for await (const _ of pool.execute.stream(numbers));
      assert.deepStrictEqual(await settings(), clean);
    });

    it('leaves the transaction it runs in open and usable', async () => {
      await pool.withTransaction(async ({ execute }) => {
        await execute.command(SQL`CREATE TABLE kept (id INT)`);
        for await (const _ of execute.stream(numbers)) break;
        await execute.command(SQL`INSERT INTO kept VALUES (1)`);
      });

      const { rows } = await pool.execute.query(SQL`SELECT id FROM kept`);
      assert.deepStrictEqual(rows, [{ id: 1 }]);
    });

    it('streams the rows a write returns and keeps all of it when the loop stops', async () => {
      await pool.execute.command(SQL`CREATE TABLE written (id INT)`);

      for await (const rows of pool.execute.stream<{ id: number }>(
        SQL`INSERT INTO written SELECT generate_series(1, ${2500}::int) RETURNING id`,
      )) {
        assert.strictEqual(rows[0]?.id, 1);
        break;
      }

      const { rows } = await pool.execute.query(
        SQL`SELECT count(*)::int AS written FROM written`,
      );
      assert.deepStrictEqual(rows, [{ written: 2500 }]);
      assert.deepStrictEqual(await settings(), clean);
    });

    it('does not count the time the loop takes against the statement timeout', async () => {
      let read = 0;
      for await (const rows of pool.execute.stream(numbers, {
        timeouts: { statementMS: 200 },
      })) {
        read += rows.length;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      assert.strictEqual(read, 5000);
    });

    it('reports a lost connection instead of the failed cleanup', async () => {
      await assert.rejects(async () => {
        for await (const _ of pool.execute.stream(
          SQL`SELECT CASE WHEN n = 1500 THEN pg_terminate_backend(pg_backend_pid()) END AS n
              FROM generate_series(1, 5000) AS n`,
        ));
      }, /terminating connection/);

      assert.deepStrictEqual(await settings(), clean);
    });

    it('reports an error in the mapping and closes the cursor', async () => {
      await pool.withTransaction(async ({ execute }) => {
        await assert.rejects(async () => {
          for await (const _ of execute.stream(numbers, {
            mapping: { n: () => assert.fail('wrong mapping') },
          }));
        }, /wrong mapping/);

        const { rows } = await execute.query(
          SQL`SELECT count(*)::int AS cursors FROM pg_cursors`,
        );
        assert.deepStrictEqual(rows, [{ cursors: 0 }]);
      });
    });

    it('keeps the first error when the stream fails in a transaction', async () => {
      await assert.rejects(
        pool.withTransaction(async ({ execute }) => {
          for await (const _ of execute.stream(SQL`SELECT 1 / 0`));
        }),
        (error) =>
          DumboError.isInstanceOf(error) &&
          /division by zero/.test(error.message),
      );
      assert.deepStrictEqual(await settings(), clean);
    });
  });
});
