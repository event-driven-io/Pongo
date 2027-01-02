import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import {
  DataError,
  InvalidOperationError,
  QueryCanceledError,
  SQL,
} from '../../../../core';
import { pgPool, type PgNativePool } from '.';

describe('PostgreSQL transaction recovery', () => {
  let database: SharedPostgreSQLDatabase;
  let nativePool: pg.Pool;
  let nativeClient: pg.PoolClient;
  let pool: PgNativePool;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    nativePool = new pg.Pool({
      connectionString: database.connectionString,
      max: 1,
    });
    pool = pgPool({
      connectionString: database.connectionString,
      pool: nativePool,
    });
    nativeClient = await nativePool.connect();
    await nativeClient.query('SELECT 1');
    assert.strictEqual(nativeClient.getTransactionStatus(), 'I');
    nativeClient.release();
  });

  afterEach(async () => {
    await pool.close();
    await nativePool.end();
  });

  const assertConnectionIsReusable = async () => {
    assert.strictEqual(nativePool.idleCount, 1);
    const client = await nativePool.connect();
    try {
      assert.strictEqual(client, nativeClient);
      assert.strictEqual(client.getTransactionStatus(), 'I');
      assert.deepStrictEqual((await client.query('SELECT 1 AS value')).rows, [
        { value: 1 },
      ]);
    } finally {
      client.release();
    }
  };

  it('returns the committed connection to the pool without an open transaction', async () => {
    await pool.withTransaction(async ({ execute }) => {
      assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
      await execute.query(SQL`SELECT 1`);
      assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
    });

    await assertConnectionIsReusable();
  });

  it('rolls back a failed statement before returning the connection to the pool', async () => {
    await assert.rejects(
      () =>
        pool.withTransaction(async ({ execute }) => {
          assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
          try {
            await execute.query(SQL`SELECT 1 / 0`);
            assert.fail('The statement should fail');
          } catch (error) {
            // Query errors can arrive before ReadyForQuery updates pg's status.
            await expect
              .poll(() => nativeClient.getTransactionStatus())
              .toBe('E');
            throw error;
          }
        }),
      DataError,
    );

    await assertConnectionIsReusable();
  });

  it('returns an idle connection when the handler catches a failed statement', async () => {
    await assert.rejects(
      () =>
        pool.withTransaction(async ({ execute }) => {
          await assert.rejects(
            () => execute.query(SQL`SELECT 1 / 0`),
            DataError,
          );
          await expect
            .poll(() => nativeClient.getTransactionStatus())
            .toBe('E');
        }),
      InvalidOperationError,
    );

    await assertConnectionIsReusable();
  });

  it.each([
    { name: 'without timeouts', options: {} },
    { name: 'with timeouts', options: { timeouts: { statementMS: 5000 } } },
  ])(
    'refuses to commit when the handler catches a failed statement $name',
    async ({ options }) => {
      await pool.execute.command(
        SQL`CREATE TABLE IF NOT EXISTS caught_failures (id INTEGER)`,
      );

      await assert.rejects(
        () =>
          pool.withTransaction(async ({ execute }) => {
            await execute.command(SQL`INSERT INTO caught_failures VALUES (1)`);
            await assert.rejects(
              () => execute.query(SQL`SELECT 1 / 0`),
              DataError,
            );
          }, options),
        {
          errorType: InvalidOperationError.ErrorType,
          message: /rolled back because a statement in it failed/,
        },
      );

      const { rows } = await pool.execute.query(
        SQL`SELECT id FROM caught_failures`,
      );
      assert.deepStrictEqual(rows, []);
      await assertConnectionIsReusable();
    },
  );

  it('commits when a failed statement was rolled back to its savepoint', async () => {
    await pool.execute.command(
      SQL`CREATE TABLE IF NOT EXISTS recovered_failures (id INTEGER)`,
    );

    await pool.withTransaction(
      async (transaction) => {
        await transaction.execute.command(
          SQL`INSERT INTO recovered_failures VALUES (1)`,
        );
        await assert.rejects(
          () =>
            transaction.withTransaction(({ execute }) =>
              execute.query(SQL`SELECT 1 / 0`),
            ),
          DataError,
        );
      },
      { allowNestedTransactions: true, useSavepoints: true },
    );

    const { rows } = await pool.execute.query(
      SQL`SELECT id FROM recovered_failures`,
    );
    assert.deepStrictEqual(rows, [{ id: 1 }]);
  });

  it('rolls back the transaction after a nested begin could not set its savepoint', async () => {
    const connection = await pool.connection();
    const transaction = connection.transaction({
      allowNestedTransactions: true,
      useSavepoints: true,
    });

    try {
      await transaction.begin();
      await assert.rejects(
        transaction.execute.query(SQL`SELECT 1 / 0`),
        DataError,
      );
      await assert.rejects(
        transaction.transaction().begin(),
        /current transaction is aborted/,
      );

      await transaction.rollback();

      assert.strictEqual(nativeClient.getTransactionStatus(), 'I');
    } finally {
      await connection.close();
    }

    await assertConnectionIsReusable();
  });

  it('commits after a nested transaction was refused because of an invalid timeout', async () => {
    const connection = await pool.connection();
    const transaction = connection.transaction({
      allowNestedTransactions: true,
    });

    try {
      await transaction.begin();
      await assert.rejects(
        transaction.transaction({ timeouts: { lockMS: -1 } }).begin(),
        /lockMS/,
      );

      await transaction.commit();

      assert.strictEqual(nativeClient.getTransactionStatus(), 'I');
    } finally {
      await connection.close();
    }

    await assertConnectionIsReusable();
  });

  it('recovers the outer transaction after rolling back a failed nested statement to its savepoint', async () => {
    await pool.withTransaction(
      async (transaction) => {
        assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
        await assert.rejects(
          () =>
            transaction.withTransaction(async ({ execute }) => {
              assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
              try {
                await execute.query(SQL`SELECT 1 / 0`);
                assert.fail('The statement should fail');
              } catch (error) {
                await expect
                  .poll(() => nativeClient.getTransactionStatus())
                  .toBe('E');
                throw error;
              }
            }),
          DataError,
        );

        assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
        const result = await transaction.execute.query<{ value: number }>(
          SQL`SELECT 1 AS value`,
        );
        assert.deepStrictEqual(result.rows, [{ value: 1 }]);
      },
      { allowNestedTransactions: true, useSavepoints: true },
    );

    await assertConnectionIsReusable();
  });

  it('rolls back a canceled statement before returning the connection to the pool', async () => {
    await assert.rejects(
      () =>
        pool.withTransaction(
          async ({ execute }) => {
            try {
              await execute.query(SQL`SELECT pg_sleep(0.2)`);
              assert.fail('The statement should time out');
            } catch (error) {
              await expect
                .poll(() => nativeClient.getTransactionStatus())
                .toBe('E');
              throw error;
            }
          },
          { statementTimeoutMS: 50 },
        ),
      QueryCanceledError,
    );

    await assertConnectionIsReusable();
  });

  it('refuses to use an ended transaction, so it cannot write in the next one', async () => {
    const table = SQL.identifier('ended_transaction_writes');
    await nativePool.query(
      'CREATE TABLE IF NOT EXISTS ended_transaction_writes (id INT)',
    );
    try {
      const ended = pool.transaction();
      await ended.begin();
      await ended.commit();

      await pool.withTransaction(async ({ execute }) => {
        await execute.command(SQL`INSERT INTO ${table} VALUES (1)`);
        await assert.rejects(
          ended.execute.command(SQL`INSERT INTO ${table} VALUES (2)`),
          InvalidOperationError,
        );
        await assert.rejects(ended.rollback(), InvalidOperationError);
      });

      const { rows } = await pool.execute.query(SQL`SELECT id FROM ${table}`);
      assert.deepStrictEqual(rows, [{ id: 1 }]);
    } finally {
      await nativePool.query('DROP TABLE ended_transaction_writes');
    }
  });

  it('refuses to begin an ended transaction again and leaves no transaction open', async () => {
    const transaction = pool.transaction();
    await transaction.begin();
    await transaction.commit();

    await assert.rejects(transaction.begin(), InvalidOperationError);

    await assertConnectionIsReusable();
  });

  it('refuses to begin an ended transaction again on a supplied client', async () => {
    const client = await nativePool.connect();
    const clientPool = pgPool({
      connectionString: database.connectionString,
      client,
    });
    try {
      const transaction = clientPool.transaction();
      await transaction.begin();
      await transaction.commit();

      await assert.rejects(transaction.begin(), InvalidOperationError);

      assert.strictEqual(client.getTransactionStatus(), 'I');
    } finally {
      await clientPool.close();
      client.release();
    }
  });

  it('after begin failed a new transaction gets a connection of its own, and rolls it back', async () => {
    const broken = await nativePool.connect();
    await broken.query('BEGIN');
    await assert.rejects(broken.query('SELECT missing_column'));
    broken.release();

    const transaction = pool.transaction();
    await assert.rejects(transaction.begin(), /current transaction is aborted/);
    await nativePool.query('ROLLBACK');
    await assert.rejects(transaction.begin(), /already completed/);

    const next = pool.transaction();
    await next.begin();
    assert.strictEqual(nativePool.idleCount, 0);
    assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
    await next.rollback();

    await assertConnectionIsReusable();
  });

  it('a rollback after a refused commit keeps the commit error and leaves no transaction open', async () => {
    const transaction = pool.transaction();
    await transaction.begin();
    await assert.rejects(transaction.execute.query(SQL`SELECT missing_column`));

    await assert.rejects(transaction.commit(), InvalidOperationError);
    await transaction.rollback();

    await assertConnectionIsReusable();
  });

  it('refuses a second transaction on a supplied client while the first one runs, and keeps the first', async () => {
    await nativePool.query('CREATE TABLE kept_rows (id INTEGER)');
    const client = await nativePool.connect();
    const supplied = pgPool({
      connectionString: database.connectionString,
      client,
    });
    try {
      await supplied.withTransaction(async (first) => {
        await first.execute.command(SQL`INSERT INTO kept_rows VALUES (1)`);
        await assert.rejects(
          supplied.withTransaction(({ execute }) =>
            execute.command(SQL`INSERT INTO kept_rows VALUES (2)`),
          ),
          /allowNestedTransactions/,
        );
      });
      const { rows } = await client.query('SELECT id FROM kept_rows');
      assert.deepStrictEqual(rows, [{ id: 1 }]);
    } finally {
      await supplied.close();
      await client.query('DROP TABLE kept_rows');
      client.release();
    }
  });

  describe.each(['pool', 'client'] as const)(
    'a transaction from a pool with a supplied %s',
    (kind) => {
      const withPool = async (
        handle: (pool: PgNativePool) => Promise<void>,
      ) => {
        await nativePool.query('CREATE TABLE kept_rows (id INTEGER)');
        const { connectionString } = database;
        const client =
          kind === 'client' ? await nativePool.connect() : undefined;
        const supplied = client
          ? (pgPool({ connectionString, client }) as unknown as PgNativePool)
          : pool;
        try {
          await handle(supplied);
          assert.strictEqual(nativeClient.getTransactionStatus(), 'I');
        } finally {
          client?.release();
          await nativePool.query('DROP TABLE kept_rows');
        }
      };

      const insert = ({ execute }: Pick<PgNativePool, 'execute'>, id: number) =>
        execute.command(
          SQL`INSERT INTO kept_rows VALUES (${SQL.plain(`${id}`)})`,
        );

      const keptRows = async (pool: PgNativePool) =>
        (
          await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM kept_rows ORDER BY id`,
          )
        ).rows.map(({ id }) => Number(id));

      const assertNextTransactionWorks = async (
        pool: PgNativePool,
        expected: number[],
      ) => {
        await pool.withTransaction(async (next) => {
          await insert(next, 100);
        });
        assert.deepStrictEqual(await keptRows(pool), [...expected, 100]);
      };

      it.each([
        { outcome: 'commits', failure: undefined, expected: [1, 2] },
        { outcome: 'rolls back', failure: new Error('stop'), expected: [] },
      ])(
        'stays open when a nested withTransaction ends, and then $outcome',
        ({ failure, expected }) =>
          withPool(async (pool) => {
            const transaction = pool.transaction({
              allowNestedTransactions: true,
            });
            await transaction.withTransaction(async (nested) => {
              await insert(nested, 1);
            });
            await insert(transaction, 2);
            if (failure) await transaction.rollback(failure);
            else await transaction.commit();

            await assertNextTransactionWorks(pool, expected);
          }),
      );

      it('stays open when its withTransaction ends, until it is committed', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await transaction.withTransaction(async (nested) => {
            await insert(nested, 1);
          });
          await insert(transaction, 2);
          await transaction.commit();

          await assert.rejects(insert(transaction, 3), InvalidOperationError);
          await assertNextTransactionWorks(pool, [1, 2]);
        }));

      it('begins with its first query when begin was not called', () =>
        withPool(async (pool) => {
          const committed = pool.transaction();
          await insert(committed, 1);
          await committed.commit();
          const rolledBack = pool.transaction();
          await insert(rolledBack, 2);
          await rolledBack.rollback();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('ends with one commit when begin was called again', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await transaction.begin();
          await insert(transaction, 1);
          await transaction.begin();
          await transaction.commit();

          await assert.rejects(transaction.commit(), /already completed/);
          await assertNextTransactionWorks(pool, [1]);
        }));

      it('begins the outer transaction when a nested one is used first', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const nested = transaction.transaction();
          await insert(nested, 1);
          await nested.commit();
          await insert(transaction, 2);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('refuses a nested transaction that is used after the outer one ended', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const nested = transaction.transaction();
          await insert(nested, 1);
          await transaction.commit();

          await assert.rejects(insert(nested, 2), InvalidOperationError);
          await assert.rejects(nested.commit(), InvalidOperationError);
          await assertNextTransactionWorks(pool, [1]);
        }));

      it('says that the outer transaction has completed when a nested one starts after it ended', () =>
        withPool((pool) =>
          pool.withConnection(async (connection) => {
            for (const source of [pool, connection]) {
              const transaction = source.transaction({
                allowNestedTransactions: true,
              });
              await transaction.begin();
              await transaction.commit();

              await assert.rejects(
                transaction.withTransaction((nested) => insert(nested, 1)),
                /Cannot start a nested transaction in a transaction that has already completed/,
              );
            }
          }),
        ));

      it('includes a nested query that still runs when the outer one commits', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const nested = transaction.transaction();
          await nested.begin();
          const inserting = insert(nested, 1);
          await transaction.commit();
          await inserting;

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('refuses to commit when a nested withTransaction failed without savepoints', () =>
        withPool(async (pool) => {
          const failure = new Error('failed');
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await insert(transaction, 1);
          await assert.rejects(
            transaction.withTransaction(async (nested) => {
              await insert(nested, 2);
              throw failure;
            }),
            failure,
          );

          await assert.rejects(
            transaction.commit(),
            (error) =>
              error instanceof InvalidOperationError &&
              /useSavepoints/.test(error.message) &&
              error.cause === failure,
          );
          await assertNextTransactionWorks(pool, []);
        }));

      it('commits the rest when a nested withTransaction failed with savepoints', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          await insert(transaction, 1);
          await assert.rejects(
            transaction.withTransaction(async (nested) => {
              await insert(nested, 2);
              throw new Error('failed');
            }),
          );
          await transaction.commit();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('keeps the error of a nested withTransaction that fails the outer one', () =>
        withPool(async (pool) => {
          const failure = new Error('failed');
          await assert.rejects(
            pool.withTransaction(
              (transaction) =>
                transaction.withTransaction(async (nested) => {
                  await insert(nested, 1);
                  throw failure;
                }),
              { allowNestedTransactions: true },
            ),
            failure,
          );

          await assertNextTransactionWorks(pool, []);
        }));

      it('refuses a nested transaction with savepoints while another one is open', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          const results = await Promise.allSettled([
            transaction.withTransaction((nested) => insert(nested, 1)),
            transaction.withTransaction((nested) => insert(nested, 2)),
          ]);
          await transaction.commit();

          assert.deepStrictEqual(
            results.map(({ status }) => status),
            ['fulfilled', 'rejected'],
          );
          await assertNextTransactionWorks(pool, [1]);
        }));

      it('refuses to commit when a savepoint rollback also undid other queries', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          const nested = transaction.transaction();
          await nested.begin();
          await insert(transaction, 1);
          await nested.rollback();

          await assert.rejects(transaction.commit(), InvalidOperationError);
          await assertNextTransactionWorks(pool, []);
        }));

      it.each(['connection', 'transaction'] as const)(
        'saves the rest when a nested transaction from the %s fails after one inside it committed',
        (source) =>
          withPool(async (pool) => {
            await pool.withConnection((connection) =>
              connection.withTransaction(
                async (transaction) => {
                  await insert(transaction, 1);
                  const outer = { connection, transaction }[source];
                  await assert.rejects(
                    outer.withTransaction(async (nested) => {
                      await insert(nested, 2);
                      await connection.withTransaction((inner) =>
                        insert(inner, 3),
                      );
                      throw new Error('failed');
                    }),
                    /failed/,
                  );
                },
                { allowNestedTransactions: true, useSavepoints: true },
              ),
            );
            await assertNextTransactionWorks(pool, [1]);
          }),
      );

      it.each([true, false])(
        'can begin after the transaction that was open when it was created ended, with nested transactions allowed: %s',
        (allowNestedTransactions) =>
          withPool(async (pool) => {
            await pool.withConnection(async (connection) => {
              const first = connection.transaction({ allowNestedTransactions });
              await insert(first, 1);
              const second = connection.transaction({
                allowNestedTransactions,
              });
              await first.commit();

              await insert(second, 2);
              await second.commit();
            });
            await assertNextTransactionWorks(pool, [1, 2]);
          }),
      );

      it('refuses to commit when one of two nested transactions of a connection at once fails', () =>
        withPool(async (pool) => {
          await assert.rejects(
            pool.withConnection((connection) =>
              connection.withTransaction(
                () =>
                  Promise.allSettled([
                    connection.withTransaction(async (nested) => {
                      await insert(nested, 1);
                      await new Promise((resolve) => setTimeout(resolve, 20));
                    }),
                    connection.withTransaction(async (nested) => {
                      await insert(nested, 2);
                      throw new Error('failed');
                    }),
                  ]),
                { allowNestedTransactions: true, useSavepoints: true },
              ),
            ),
            InvalidOperationError,
          );
          await assertNextTransactionWorks(pool, []);
        }));

      it('can begin after its withTransaction was refused', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await assert.rejects(
            transaction.withTransaction(() => Promise.resolve()),
            /allowNestedTransactions/,
          );

          await transaction.begin();
          await insert(transaction, 1);
          await transaction.commit();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('gives its connection back every time it is refused and rolled back', () =>
        withPool(async (pool) => {
          for (let attempt = 0; attempt < 3; attempt++) {
            const transaction = pool.transaction();
            await assert.rejects(
              transaction.withTransaction(() => Promise.resolve()),
              /allowNestedTransactions/,
            );
            await transaction.rollback();
          }

          await assertNextTransactionWorks(pool, []);
        }));

      it.each(['commit', 'rollback'] as const)(
        'leaves nothing behind when nothing was started, after %s',
        (end) =>
          withPool(async (pool) => {
            const controller = new AbortController();
            const transaction = pool.transaction({
              abort: { signal: controller.signal },
            });
            await transaction[end]();
            controller.abort(new Error('left behind'));

            await assertNextTransactionWorks(pool, []);
          }),
      );

      it('is rolled back when rollback is called while it still begins', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          const beginning = transaction.begin();
          await transaction.rollback();
          await beginning;

          await assertNextTransactionWorks(pool, []);
        }));

      it('gives its connection back when rolled back while its query still runs', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          const running = transaction.execute.query(SQL`SELECT 1`);
          await transaction.rollback().catch(() => {});
          await running;

          await assertNextTransactionWorks(pool, []);
        }));

      it('begins once when begin is called twice at the same time', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await Promise.all([transaction.begin(), transaction.begin()]);

          await insert(transaction, 1);
          await transaction.commit();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('rolls back queries its handler sent without waiting for them and then failed', () =>
        withPool(async (pool) => {
          const sent: Promise<unknown>[] = [];
          await assert.rejects(
            pool.withTransaction(({ execute }) => {
              for (const id of [1, 2, 3])
                sent.push(
                  execute.command(SQL`INSERT INTO kept_rows VALUES (${id})`),
                );
              return Promise.reject(new Error('failed'));
            }),
            /failed/,
          );
          await Promise.allSettled(sent);

          await assertNextTransactionWorks(pool, []);
        }));

      it('keeps queries its handler sent without waiting for them', () =>
        withPool(async (pool) => {
          await pool.withTransaction(({ execute }) => {
            for (const id of [1, 2, 3])
              void execute.command(SQL`INSERT INTO kept_rows VALUES (${id})`);
            return Promise.resolve();
          });

          await assertNextTransactionWorks(pool, [1, 2, 3]);
        }));

      it('keeps its connection until commit has finished when a rollback is refused meanwhile', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          const inserting = transaction.execute.command(
            SQL`INSERT INTO kept_rows VALUES (${1})`,
          );
          const committing = transaction.commit();
          await assert.rejects(transaction.rollback(), /already completed/);

          await assert.rejects(
            pool.withTransaction(async ({ execute }) => {
              await execute.command(SQL`INSERT INTO kept_rows VALUES (${2})`);
              throw new Error('failed');
            }),
          );
          await Promise.all([inserting, committing]);

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('leaves nothing behind for the next one when its withTransaction was refused', () =>
        withPool(async (pool) => {
          const controller = new AbortController();
          const transaction = pool.transaction({
            abort: { signal: controller.signal },
          });
          await assert.rejects(
            transaction.withTransaction(() => Promise.resolve()),
            /allowNestedTransactions/,
          );
          await transaction.rollback();
          controller.abort(new Error('left behind'));

          await assertNextTransactionWorks(pool, []);
        }));

      it('includes a query made before begin has finished', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await Promise.all([transaction.begin(), insert(transaction, 1)]);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('keeps a query made right before commit', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          await Promise.all([insert(transaction, 1), transaction.commit()]);

          await assertNextTransactionWorks(pool, [1]);
        }));

      it.each(['commit', 'rollback'] as const)(
        'refuses a query made before %s has finished',
        (end) =>
          withPool(async (pool) => {
            const transaction = pool.transaction();
            await transaction.begin();
            const [, late] = await Promise.allSettled([
              transaction[end](),
              insert(transaction, 1),
            ]);

            assert.strictEqual(late.status, 'rejected');
            await assertNextTransactionWorks(pool, []);
          }),
      );

      it.each(['commit', 'rollback'] as const)(
        'refuses withTransaction after %s, also when it has not finished yet',
        (end) =>
          withPool(async (pool) => {
            const transaction = pool.transaction({
              allowNestedTransactions: true,
            });
            let hasRun = false;
            const runNested = () =>
              transaction.withTransaction(() => {
                hasRun = true;
                return Promise.resolve();
              });
            await transaction.begin();
            const [, early] = await Promise.allSettled([
              transaction[end](),
              runNested(),
            ]);

            assert.strictEqual(early.status, 'rejected');
            await assert.rejects(runNested(), InvalidOperationError);
            assert.strictEqual(hasRun, false);
            await assertNextTransactionWorks(pool, []);
          }),
      );

      it('is over when it is committed inside its own withTransaction', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const outcome = await transaction
            .withTransaction(async (nested) => {
              await insert(nested, 1);
              await transaction.commit();
            })
            .then(String, String);

          assert.match(outcome, /already completed/);
          await assert.rejects(transaction.begin(), InvalidOperationError);

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('gives withTransaction a transaction that is over when it ends', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const given = await transaction.withTransaction((nested) =>
            Promise.resolve({ result: nested, success: true }),
          );

          await assert.rejects(insert(given, 1), InvalidOperationError);
          await transaction.rollback();
          await assertNextTransactionWorks(pool, []);
        }));

      it('gives its connection back when it was aborted before begin', () =>
        withPool(async (pool) => {
          const controller = new AbortController();
          const transaction = pool.transaction({
            abort: { signal: controller.signal },
          });
          controller.abort(new Error('stopped'));
          await assert.rejects(transaction.begin(), /stopped/);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('begins only after a rollback called before it has finished', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          const [, begun] = await Promise.allSettled([
            transaction.rollback(),
            transaction.begin(),
          ]);
          if (begun.status === 'fulfilled') await transaction.commit();

          await assertNextTransactionWorks(pool, []);
        }));

      it('gives its connection back when it is aborted during a nested transaction', () =>
        withPool(async (pool) => {
          const controller = new AbortController();
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            abort: { signal: controller.signal },
          });
          await transaction.begin();
          const nested = transaction.transaction();
          await insert(nested, 1);
          controller.abort(new Error('stopped'));
          await assert.rejects(nested.commit(), /stopped/);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('refuses to be used after it was committed with nothing started', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.commit();

          await assert.rejects(insert(transaction, 1), InvalidOperationError);
          await assertNextTransactionWorks(pool, []);
        }));

      it('is rolled back whole after a nested commit failed', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          await transaction.begin();
          await insert(transaction, 1);
          const nested = transaction.transaction();
          await assert.rejects(
            nested.execute.query(SQL`SELECT missing_column`),
          );
          await assert.rejects(nested.commit());
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));
    },
  );

  it('keeps writes of others outside while a nested withTransaction ends', async () => {
    const twoConnections = new pg.Pool({
      connectionString: database.connectionString,
      max: 2,
    });
    const shared = pgPool({
      connectionString: database.connectionString,
      pool: twoConnections,
    });
    const table = SQL`writes_of_others`;
    await shared.execute.command(SQL`CREATE TABLE ${table} (id INTEGER)`);
    try {
      const transaction = shared.transaction({ allowNestedTransactions: true });
      await transaction.withTransaction(({ execute }) =>
        execute.command(SQL`INSERT INTO ${table} VALUES (1)`),
      );
      await shared.execute.command(SQL`INSERT INTO ${table} VALUES (2)`);
      await transaction.rollback();

      const { rows } = await shared.execute.query(SQL`SELECT id FROM ${table}`);
      assert.deepStrictEqual(rows, [{ id: 2 }]);
    } finally {
      await shared.execute.command(SQL`DROP TABLE ${table}`);
      await shared.close();
      await twoConnections.end();
    }
  });

  describe('a write after a connection came back with an open transaction', () => {
    const begin = SQL`BEGIN`;
    const insert = (id: number) => SQL`INSERT INTO ${table} VALUES (${id})`;
    let observer: pg.Client;
    let table: SQL;
    let tables = 0;

    beforeEach(async () => {
      table = SQL`${SQL.identifier(`writes_after_open_transaction_${++tables}`)}`;
      await pool.execute.command(SQL`CREATE TABLE ${table} (id INTEGER)`);
      observer = new pg.Client({
        connectionString: database.connectionString,
      });
      await observer.connect();
    });

    afterEach(() => observer.end());

    const savedIds = async () => {
      const { rows } = await observer.query<{ id: number }>(
        `SELECT id FROM writes_after_open_transaction_${tables} ORDER BY id`,
      );
      return rows.map(({ id }) => id);
    };

    it('is saved when BEGIN was sent on a connection and never ended', async () => {
      await pool.withConnection(async ({ execute }) => {
        await execute.command(begin);
        await execute.command(insert(1));
      });

      await pool.execute.command(insert(2));

      assert.deepStrictEqual(await savedIds(), [2]);
    });

    it('is saved when a statement failed after BEGIN', async () => {
      await assert.rejects(
        pool.withConnection(async ({ execute }) => {
          await execute.command(begin);
          await execute.command(insert(1));
          await execute.query(SQL`SELECT 1 / 0`);
        }),
        DataError,
      );

      await pool.execute.command(insert(2));

      assert.deepStrictEqual(await savedIds(), [2]);
    });

    it('is saved when BEGIN was sent on the pool', async () => {
      await pool.execute.command(begin);

      await pool.execute.command(insert(2));

      assert.deepStrictEqual(await savedIds(), [2]);
    });

    it('does not get the timeouts of the connection that left it open', async () => {
      const timeoutOf = async () => {
        const { rows } = await pool.execute.query<{
          statement_timeout: string;
        }>(SQL`SHOW statement_timeout`);
        return rows[0]?.statement_timeout;
      };
      const before = await timeoutOf();

      await pool.withConnection(({ execute }) => execute.command(begin), {
        timeouts: { statementMS: 4321 },
      });

      assert.strictEqual(await timeoutOf(), before);
    });

    it('is saved when the client timeout stopped a transaction', async () => {
      const timingOutNativePool = new pg.Pool({
        connectionString: database.connectionString,
        max: 1,
        query_timeout: 200,
      });
      const timingOut = pgPool({
        connectionString: database.connectionString,
        pool: timingOutNativePool,
      });
      try {
        await assert.rejects(
          timingOut.withTransaction(({ execute }) =>
            execute.query(SQL`SELECT pg_sleep(0.6)`),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 700));
        await timingOut.execute.command(insert(2));
      } finally {
        await timingOutNativePool.end();
      }

      assert.deepStrictEqual(await savedIds(), [2]);
    });

    it('is saved when a nested transaction hid a failed statement', async () => {
      await assert.rejects(
        pool.withTransaction(
          async (transaction) => {
            await transaction.execute.command(insert(1));
            await transaction.withTransaction(async ({ execute }) => {
              await execute.query(SQL`SELECT 1 / 0`).catch(() => {});
            });
          },
          { allowNestedTransactions: true, useSavepoints: true },
        ),
      );

      await pool.execute.command(insert(2));

      assert.deepStrictEqual(await savedIds(), [2]);
    });
  });

  it('an aborted begin does not wait for a busy connection, and leaves it usable', async () => {
    await pool.withTransaction(async ({ execute }) => {
      await execute.query(SQL`SELECT 1`);
      const controller = new AbortController();
      const waiting = pool.transaction({
        abort: { signal: controller.signal },
      });
      controller.abort(new Error('stopped'));
      await assert.rejects(waiting.begin(), /stopped/);
    });

    await pool.withTransaction(() => Promise.resolve());
  });

  it('closing a connection does not wait until it is open', async () => {
    await pool.withConnection(async ({ execute }) => {
      await execute.query(SQL`SELECT 1`);
      const waiting = await pool.connection();
      const opening = waiting.open();
      await waiting.close();
      void opening.catch(() => {});
    });

    await pool.withTransaction(() => Promise.resolve());
  });
});
