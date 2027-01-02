import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'assert';
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, it } from 'vitest';
import pg from 'pg';
import { pgPool } from '.';
import { SQL } from '../../../../core';
import { pgConnection } from './connection';
import { endPgPool, getPgPool } from './pool';

describe('pg', () => {
  let database: SharedPostgreSQLDatabase;
  let connectionString: string;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    connectionString = database.connectionString;
  });

  afterAll(async () => {
    await database.close();
  });

  describe('pgPool', () => {
    it('connects using default pool', async () => {
      const pool = pgPool({ connectionString });
      const connection = await pool.connection();

      try {
        await connection.execute.query(SQL`SELECT 1`);
      } catch (error) {
        console.log(error);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it.each([{ pooled: true }, { pooled: false }])(
      'connects again after a failed connect when pooled is $pooled',
      async ({ pooled }) => {
        const databaseName = `late_${randomUUID().replaceAll('-', '')}`;
        const lateDatabase = new URL(connectionString);
        lateDatabase.pathname = databaseName;
        const admin = pgPool({ connectionString });
        const pool = pooled
          ? pgPool({ connectionString: lateDatabase.href })
          : pgPool({ connectionString: lateDatabase.href, pooled: false });
        const connection = await pool.connection();

        try {
          await assert.rejects(
            connection.execute.query(SQL`SELECT 1`),
            /does not exist/,
          );
          await admin.execute.command(
            SQL`CREATE DATABASE ${SQL.identifier(databaseName)}`,
          );

          const result = await connection.execute.query(SQL`SELECT 1 AS value`);

          assert.deepStrictEqual(result.rows, [{ value: 1 }]);
        } finally {
          await connection.close();
          await pool.close();
          await admin.execute.command(
            SQL`DROP DATABASE IF EXISTS ${SQL.identifier(databaseName)}`,
          );
          await admin.close();
        }
      },
    );

    it('does not close a supplied native pool when the pool closes', async () => {
      const nativePool = getPgPool(connectionString);
      const pool = pgPool({ connectionString, pool: nativePool });

      try {
        const connection = await pool.connection();
        try {
          await connection.execute.query(SQL`SELECT 1`);
        } finally {
          await connection.close();
          await pool.close();
        }

        const result = await nativePool.query<{ value: number }>(
          'SELECT 1 AS value',
        );
        assert.deepStrictEqual(result.rows, [{ value: 1 }]);
      } finally {
        await endPgPool({ connectionString });
      }
    });

    it('connects using client', async () => {
      const pool = pgPool({
        connectionString,
        pooled: false,
      });
      const connection = await pool.connection();

      try {
        await connection.execute.query(SQL`SELECT 1`);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('does not close a supplied client when the pool closes', async () => {
      const existingClient = new pg.Client({ connectionString });
      await existingClient.connect();

      const pool = pgPool({
        connectionString,
        client: existingClient,
      });
      try {
        const connection = await pool.connection();
        try {
          await connection.execute.query(SQL`SELECT 1`);
        } finally {
          await connection.close();
          await pool.close();
        }

        const result = await existingClient.query<{ value: number }>(
          'SELECT 1 AS value',
        );
        assert.deepStrictEqual(result.rows, [{ value: 1 }]);
      } finally {
        await existingClient.end();
      }
    });

    it('connects using connected ambient connected connection from pool', async () => {
      const ambientPool = pgPool({ connectionString });
      const ambientConnection = await ambientPool.connection();
      await ambientConnection.open();

      const pool = pgPool({
        connectionString,
        connection: ambientConnection,
      });

      try {
        await pool.execute.query(SQL`SELECT 1`);
      } finally {
        await pool.close();
        await ambientConnection.close();
        await ambientPool.close();
      }
    });

    it('connects using connected ambient connected connection', async () => {
      const client = new pg.Client({ connectionString });
      await client.connect();

      const ambientConnection = pgConnection({
        type: 'Client',
        connect: () => Promise.resolve(client),
        close: () => client.end(),
        serializer: {} as never,
      });
      await ambientConnection.open();

      try {
        const pool = pgPool({
          connectionString,
          connection: ambientConnection,
        });

        try {
          await pool.execute.query(SQL`SELECT 1`);
        } finally {
          await pool.close();
        }

        await ambientConnection.execute.query(SQL`SELECT 1`);
      } finally {
        await ambientConnection.close();
      }
    });

    it('connects using connected ambient connected connection and using transaction on pool', async () => {
      const client = new pg.Client({ connectionString });
      await client.connect();

      const ambientConnection = pgConnection({
        type: 'Client',
        connect: () => Promise.resolve(client),
        close: () => client.end(),
        serializer: {} as never,
      });
      await ambientConnection.open();

      try {
        const pool = pgPool({
          connectionString,
          connection: ambientConnection,
        });

        try {
          await pool.withTransaction(async (tx) => {
            await tx.execute.query(SQL`SELECT 1`);
          });
        } finally {
          await pool.close();
        }

        await ambientConnection.withTransaction(async (tx) => {
          await tx.execute.query(SQL`SELECT 1`);
        });
      } finally {
        await ambientConnection.close();
      }
    });

    it('withConnection on ambient pool does not close the ambient connection', async () => {
      const client = new pg.Client({ connectionString });
      await client.connect();

      const ambientConnection = pgConnection({
        type: 'Client',
        connect: () => Promise.resolve(client),
        close: () => client.end(),
        serializer: {} as never,
      });
      await ambientConnection.open();

      try {
        const pool = pgPool({
          connectionString,
          connection: ambientConnection,
        });

        await pool.withConnection(async (conn) => {
          await conn.execute.query(SQL`SELECT 1`);
        });

        await pool.close();

        await ambientConnection.execute.query(SQL`SELECT 1`);
      } finally {
        await ambientConnection.close();
      }
    });

    it('connects using connected ambient not-connected connection', async () => {
      const ambientPool = pgPool({ connectionString });
      const ambientConnection = await ambientPool.connection();

      const pool = pgPool({
        connectionString,
        connection: ambientConnection,
      });

      try {
        await pool.execute.query(SQL`SELECT 1`);
      } finally {
        await pool.close();
        await ambientConnection.close();
        await ambientPool.close();
      }
    });

    it('connects using ambient connected connection with transaction', async () => {
      const ambientPool = pgPool({ connectionString });
      const ambientConnection = await ambientPool.connection();
      await ambientConnection.open();

      try {
        await ambientConnection.withTransaction<void>(async () => {
          const pool = pgPool({
            connectionString,
            connection: ambientConnection,
          });
          try {
            await pool.execute.query(SQL`SELECT 1`);

            return { success: true, result: undefined };
          } finally {
            await pool.close();
          }
        });
      } finally {
        await ambientConnection.close();
        await ambientPool.close();
      }
    });

    it('connects using ambient not-connected connection with transaction', async () => {
      const ambientPool = pgPool({ connectionString });
      const ambientConnection = await ambientPool.connection();

      try {
        await ambientConnection.withTransaction<void>(async () => {
          const pool = pgPool({
            connectionString,
            connection: ambientConnection,
          });
          try {
            await pool.execute.query(SQL`SELECT 1`);

            return { success: true, result: undefined };
          } finally {
            await pool.close();
          }
        });
      } finally {
        await ambientConnection.close();
        await ambientPool.close();
      }
    });

    it('connects using ambient connection in withConnection scope', async () => {
      const ambientPool = pgPool({ connectionString });
      try {
        await ambientPool.withConnection(async (ambientConnection) => {
          const pool = pgPool({
            connectionString,
            connection: ambientConnection,
          });
          try {
            await pool.execute.query(SQL`SELECT 1`);

            return { success: true, result: undefined };
          } finally {
            await pool.close();
          }
        });
      } finally {
        await ambientPool.close();
      }
    });

    it('connects using ambient connection in withConnection and withTransaction scope', async () => {
      const ambientPool = pgPool({ connectionString });
      try {
        await ambientPool.withConnection((ambientConnection) =>
          ambientConnection.withTransaction<void>(async () => {
            const pool = pgPool({
              connectionString,
              connection: ambientConnection,
            });
            try {
              await pool.execute.query(SQL`SELECT 1`);
            } finally {
              await pool.close();
            }
          }),
        );
      } finally {
        await ambientPool.close();
      }
    });

    it('accepts isolation level in transaction options', async () => {
      const pool = pgPool({ connectionString });
      try {
        await pool.withTransaction(
          async (tx) => {
            await tx.execute.query(SQL`SELECT 1`);
          },
          { isolationLevel: 'READ COMMITTED' },
        );
      } finally {
        await pool.close();
      }
    });

    it('honors an already-aborted default transaction option', async () => {
      const controller = new AbortController();
      const abortReason = new Error('default PostgreSQL transaction aborted');
      controller.abort(abortReason);
      const pool = pgPool({
        connectionString,
        transactionOptions: { abort: { signal: controller.signal } },
      });
      const connection = await pool.connection();
      let callbackCalled = false;

      try {
        await assert.rejects(
          () =>
            connection.withTransaction(() => {
              callbackCalled = true;
              return Promise.resolve();
            }),
          (error) => error === abortReason,
        );
        assert.strictEqual(callbackCalled, false);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('rejects begin when aborted after creating an explicit transaction', async () => {
      const controller = new AbortController();
      const abortReason = new Error(
        'PostgreSQL transaction aborted before begin',
      );
      const pool = pgPool({ connectionString });
      const connection = await pool.connection();

      try {
        const transaction = connection.transaction({
          abort: { signal: controller.signal },
        });
        controller.abort(abortReason);

        await assert.rejects(
          () => transaction.begin(),
          (error) => error === abortReason,
        );

        await connection.withTransaction(async (nextTransaction) => {
          await nextTransaction.execute.query(SQL`SELECT 1`);
        });
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('rolls back when aborted during a callback that ignores its context', async () => {
      const controller = new AbortController();
      const abortReason = new Error(
        'PostgreSQL transaction aborted during callback',
      );
      const pool = pgPool({ connectionString });
      const connection = await pool.connection();

      try {
        await connection.execute.command(
          SQL`CREATE TEMP TABLE abort_context_test (id INTEGER PRIMARY KEY)`,
        );

        await assert.rejects(
          () =>
            connection.withTransaction(
              async (transaction) => {
                await transaction.execute.command(
                  SQL`INSERT INTO abort_context_test (id) VALUES (1)`,
                );
                controller.abort(abortReason);
              },
              { abort: { signal: controller.signal } },
            ),
          (error) => error === abortReason,
        );

        const result = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*)::int AS count FROM abort_context_test`,
        );
        assert.strictEqual(result.rows[0]?.count, 0);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('accepts readonly in transaction options', async () => {
      const pool = pgPool({ connectionString });
      try {
        await pool.execute.command(
          SQL`CREATE TABLE IF NOT EXISTS test_readonly (id INTEGER PRIMARY KEY, value TEXT)`,
        );
        await pool.execute.command(
          SQL`INSERT INTO test_readonly (id, value) VALUES (1, 'test')`,
        );

        await pool.withTransaction(
          async (tx) => {
            const result = await tx.execute.query(
              SQL`SELECT value FROM test_readonly WHERE id = 1`,
            );
            if (result.rows[0]?.value !== 'test') {
              throw new Error('Read-only transaction query failed');
            }
          },
          { readonly: true },
        );

        await pool.execute.command(SQL`DROP TABLE test_readonly`);
      } finally {
        await pool.close();
      }
    });

    it('accepts both isolation level and readonly in transaction options', async () => {
      const pool = pgPool({ connectionString });
      try {
        await pool.execute.command(
          SQL`CREATE TABLE IF NOT EXISTS test_iso_readonly (id INTEGER PRIMARY KEY, value TEXT)`,
        );
        await pool.execute.command(
          SQL`INSERT INTO test_iso_readonly (id, value) VALUES (1, 'test')`,
        );

        await pool.withTransaction(
          async (tx) => {
            const result = await tx.execute.query(
              SQL`SELECT value FROM test_iso_readonly WHERE id = 1`,
            );
            if (result.rows[0]?.value !== 'test') {
              throw new Error('Transaction query failed');
            }
          },
          { isolationLevel: 'SERIALIZABLE', readonly: true },
        );

        await pool.execute.command(SQL`DROP TABLE test_iso_readonly`);
      } finally {
        await pool.close();
      }
    });

    it('throws an actionable error for nested transactions by default', async () => {
      const pool = pgPool({ connectionString });
      const connection = await pool.connection();

      try {
        await assert.rejects(
          () =>
            connection.withTransaction(async () => {
              await connection.withTransaction(async () => {
                await connection.execute.query(SQL`SELECT 1`);
              });
            }),
          (error) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /allowNestedTransactions/);
            return true;
          },
        );
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('saves nothing and refuses to commit when a nested transaction rolled back without savepoints', async () => {
      const pool = pgPool({ connectionString });
      const connection = await pool.connection();

      try {
        await connection.execute.command(
          SQL`CREATE TEMP TABLE tx_nested_no_savepoints (id INTEGER PRIMARY KEY)`,
        );

        await assert.rejects(
          connection.withTransaction(
            async () => {
              await connection.execute.command(
                SQL`INSERT INTO tx_nested_no_savepoints (id) VALUES (1)`,
              );

              await connection.withTransaction(async () => {
                await connection.execute.command(
                  SQL`INSERT INTO tx_nested_no_savepoints (id) VALUES (2)`,
                );

                return { success: false, result: undefined };
              });

              await connection.execute.command(
                SQL`INSERT INTO tx_nested_no_savepoints (id) VALUES (3)`,
              );
            },
            { allowNestedTransactions: true },
          ),
          /a nested transaction in it was rolled back/,
        );

        const result = await connection.execute.query<{ id: number }>(
          SQL`SELECT id FROM tx_nested_no_savepoints ORDER BY id`,
        );

        assert.deepStrictEqual(
          result.rows.map((row) => row.id),
          [],
        );
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('rolls back only nested work when savepoints are enabled', async () => {
      const pool = pgPool({ connectionString });
      const connection = await pool.connection();

      try {
        await connection.execute.command(
          SQL`CREATE TEMP TABLE tx_nested_savepoints (id INTEGER PRIMARY KEY)`,
        );

        await connection.withTransaction(
          async () => {
            await connection.execute.command(
              SQL`INSERT INTO tx_nested_savepoints (id) VALUES (1)`,
            );

            await connection.withTransaction(async () => {
              await connection.execute.command(
                SQL`INSERT INTO tx_nested_savepoints (id) VALUES (2)`,
              );

              return { success: false, result: undefined };
            });

            await connection.execute.command(
              SQL`INSERT INTO tx_nested_savepoints (id) VALUES (3)`,
            );
          },
          { allowNestedTransactions: true, useSavepoints: true },
        );

        const result = await connection.execute.query<{ id: number }>(
          SQL`SELECT id FROM tx_nested_savepoints ORDER BY id`,
        );

        assert.deepStrictEqual(
          result.rows.map((row) => row.id),
          [1, 3],
        );
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('propagates pool transaction options to acquired connections', async () => {
      const pool = pgPool({
        connectionString,
        transactionOptions: {
          allowNestedTransactions: true,
          useSavepoints: true,
        },
      });
      const connection = await pool.connection();

      try {
        await connection.execute.command(
          SQL`CREATE TEMP TABLE tx_pool_default_savepoints (id INTEGER PRIMARY KEY)`,
        );

        await connection.withTransaction(async () => {
          await connection.execute.command(
            SQL`INSERT INTO tx_pool_default_savepoints (id) VALUES (1)`,
          );

          await connection.withTransaction(async () => {
            await connection.execute.command(
              SQL`INSERT INTO tx_pool_default_savepoints (id) VALUES (2)`,
            );

            return { success: false, result: undefined };
          });
        });

        const result = await connection.execute.query<{ id: number }>(
          SQL`SELECT id FROM tx_pool_default_savepoints ORDER BY id`,
        );

        assert.deepStrictEqual(
          result.rows.map((row) => row.id),
          [1],
        );
      } finally {
        await connection.close();
        await pool.close();
      }
    });
  });
});
