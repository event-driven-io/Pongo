import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'node:assert';
import pg from 'pg';
import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  DataError,
  DumboError,
  ForeignKeyViolationError,
  JSONSerializer,
  QueryCanceledError,
  SQL,
} from '../../../../core';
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

    it('lets several loops that write share one connection when each runs in its own transaction', async () => {
      await pool.execute.command(
        SQL`CREATE TABLE loop_writes (loop INTEGER, row_count INTEGER)`,
      );

      await Promise.all(
        [1, 2, 3].map((loop) =>
          pool.withTransaction(async ({ execute }) => {
            for await (const rows of execute.stream<{ n: number }>(numbers))
              await execute.command(
                SQL`INSERT INTO loop_writes VALUES (${loop}, ${rows.length})`,
              );
          }),
        ),
      );

      const { rows } = await pool.execute.query(
        SQL`SELECT loop, CAST(sum(row_count) AS INTEGER) AS total FROM loop_writes GROUP BY loop ORDER BY loop`,
      );
      assert.deepStrictEqual(
        rows,
        [1, 2, 3].map((loop) => ({ loop, total: 5000 })),
      );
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

    it('rejects when the write it streamed is refused at commit', async () => {
      await pool.execute.command(
        SQL`CREATE TABLE parents (id INT PRIMARY KEY);
          CREATE TABLE children (id INT REFERENCES parents (id) DEFERRABLE INITIALLY DEFERRED);`,
      );

      await assert.rejects(
        async () => {
          for await (const _ of pool.execute.stream(
            SQL`INSERT INTO children VALUES (1) RETURNING id`,
          ));
        },
        (error) =>
          DumboError.isInstanceOf(error, {
            errorType: ForeignKeyViolationError.ErrorType,
          }),
      );
      assert.deepStrictEqual(await settings(), clean);
    });

    it.each([
      {
        name: 'stream',
        run: async (timingOut: PgNativePool) => {
          for await (const _ of timingOut.execute.stream(
            SQL`SELECT pg_sleep(0.6)`,
          ));
        },
      },
      {
        name: 'transaction',
        run: (timingOut: PgNativePool) =>
          timingOut.withTransaction(({ execute }) =>
            execute.query(SQL`SELECT pg_sleep(0.6)`),
          ),
      },
    ])(
      'saves a write that follows a $name stopped by the client timeout',
      async ({ name, run }) => {
        await pool.execute.command(
          SQL`CREATE TABLE ${SQL.identifier(`after_${name}`)} (id INT)`,
        );
        const nativePool = new pg.Pool({
          connectionString: database.connectionString,
          max: 1,
          query_timeout: 200,
        });
        const timingOut = pgPool({
          connectionString: database.connectionString,
          pool: nativePool,
        });
        try {
          await assert.rejects(run(timingOut));
          await new Promise((resolve) => setTimeout(resolve, 700));
          await timingOut.execute.command(
            SQL`INSERT INTO ${SQL.identifier(`after_${name}`)} VALUES (1)`,
          );
        } finally {
          await nativePool.end();
        }

        const { rows } = await pool.execute.query(
          SQL`SELECT id FROM ${SQL.identifier(`after_${name}`)}`,
        );
        assert.deepStrictEqual(rows, [{ id: 1 }]);
      },
    );

    it('streams on a pool that opens a new client each time', async () => {
      const notPooled = pgPool({
        connectionString: database.connectionString,
        pooled: false,
      });
      try {
        const sizes: number[] = [];
        for await (const rows of notPooled.execute.stream(numbers))
          sizes.push(rows.length);
        assert.deepStrictEqual(sizes, [1000, 1000, 1000, 1000, 1000]);
      } finally {
        await notPooled.close();
      }
    });

    it('keeps its timeout away from the statements the loop runs', async () => {
      await pool.withTransaction(async ({ execute }) => {
        for await (const _ of execute.stream(numbers, {
          timeouts: { statementMS: 50 },
        })) {
          await execute.query(SQL`SELECT pg_sleep(0.1)`);
          break;
        }
      });
    });

    it('stops a statement that takes longer than its timeout', async () => {
      for (const stream of [
        (sql: SQL) =>
          pool.execute.stream(sql, { timeouts: { statementMS: 50 } }),
        (sql: SQL) => pool.execute.stream(sql, { timeoutMS: 50 }),
      ])
        await assert.rejects(
          async () => {
            for await (const _ of stream(SQL`SELECT pg_sleep(1)`));
          },
          (error) =>
            DumboError.isInstanceOf(error, {
              errorType: QueryCanceledError.ErrorType,
            }),
        );
      assert.deepStrictEqual(await settings(), clean);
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

    it('rejects when a value cannot be parsed and keeps the connection usable', async () => {
      const failing = pgPool({
        connectionString: `${database.connectionString}?application_name=failing-parser`,
        serialization: {
          serializer: {
            ...JSONSerializer,
            deserialize: () => assert.fail('wrong JSON'),
          },
        },
      });
      const documents = SQL`SELECT '{}'::jsonb AS data FROM generate_series(1, 5000)`;
      try {
        await assert.rejects(async () => {
          for await (const _ of failing.execute.stream(documents));
        }, /wrong JSON/);

        await failing.withTransaction(async ({ execute }) => {
          await assert.rejects(async () => {
            for await (const _ of execute.stream(documents));
          }, /wrong JSON/);

          const { rows } = await execute.query(
            SQL`SELECT count(*)::int AS cursors FROM pg_cursors`,
          );
          assert.deepStrictEqual(rows, [{ cursors: 0 }]);
        });
      } finally {
        await failing.close();
      }
    });

    it('reads everything first on a pg pool in pipeline mode', async () => {
      const pipelinePool = new pg.Pool({
        connectionString: database.connectionString,
        pipeline: true,
      });
      const pipelined = pgPool({
        connectionString: database.connectionString,
        pool: pipelinePool,
      });
      try {
        let read = 0;
        for await (const rows of pipelined.execute.stream(numbers))
          read += rows.length;
        assert.strictEqual(read, 5000);
      } finally {
        await pipelined.close();
        await pipelinePool.end();
      }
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
