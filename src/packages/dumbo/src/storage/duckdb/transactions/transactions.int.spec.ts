import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  DumboError,
  InvalidOperationError,
  JSONSerializer,
  SerializationError,
  SQL,
} from '../../../core';
import { duckdbConnection } from '../connections/connection';
import { duckdbPool, type DuckDBPool } from '../pool/pool';
import type { DuckDBTransaction } from './transaction';

const withDeadline = { timeout: 30000 };

const databases = [
  { testName: 'in-memory', file: undefined },
  { testName: 'file', file: 'test.duckdb' },
];

const readRows = async (pool: DuckDBPool) =>
  (await pool.execute.query(SQL`SELECT id, name FROM t ORDER BY id`)).rows;

const createTableWithRow = async (fileName: string) => {
  const pool = duckdbPool({ fileName });
  try {
    await pool.execute.command(
      SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
    );
    await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
  } finally {
    await pool.close();
  }
};

const isReadOnlyRefusal = (error: unknown) =>
  DumboError.isInstanceOf(error) && /read-only mode/.test(error.message);

describe('DuckDB transactions', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  describe.each(databases)(
    'transactions with $testName database',
    ({ file }) => {
      let pool: DuckDBPool;

      beforeEach(async () => {
        pool = duckdbPool({
          fileName: file ? path.join(directory, file) : ':memory:',
        });
        await pool.execute.command(
          SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
        );
      });

      afterEach(() => pool.close());

      it(
        'a transaction commits its rows and a failing one leaves none',
        withDeadline,
        async () => {
          await pool.withTransaction((transaction) =>
            transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
          );
          await assert.rejects(
            pool.withTransaction(async (transaction) => {
              await transaction.execute.command(
                SQL`INSERT INTO t VALUES (2, 'b')`,
              );
              throw new Error('handler failed');
            }),
            /handler failed/,
          );

          assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
        },
      );

      it(
        'a transaction whose handler returns success false is rolled back and gives back its result',
        withDeadline,
        async () => {
          const result = await pool.withTransaction(async (transaction) => {
            await transaction.execute.command(
              SQL`INSERT INTO t VALUES (1, 'a')`,
            );
            return { success: false, result: 'kept' };
          });

          assert.strictEqual(result, 'kept');
          assert.deepStrictEqual(await readRows(pool), []);
        },
      );

      it(
        'a second begin is refused and keeps the transaction',
        withDeadline,
        async () => {
          await pool.execute.command(SQL`CREATE TABLE begun (id INTEGER)`);
          const transaction = pool.transaction();
          await transaction.begin();
          await transaction.execute.command(SQL`INSERT INTO begun VALUES (1)`);

          await Promise.all([
            assert.rejects(transaction.begin(), InvalidOperationError),
            assert.rejects(transaction.begin(), InvalidOperationError),
          ]);
          await transaction.commit();

          const { rows } = await pool.execute.query(SQL`SELECT id FROM begun`);
          assert.deepStrictEqual(rows, [{ id: 1 }]);
        },
      );

      it(
        'a nested transaction keeps the connection of the outer one',
        withDeadline,
        async () => {
          await pool.execute.command(SQL`CREATE TABLE nested (id INTEGER)`);
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await transaction.begin();
          await transaction.withTransaction(({ execute }) =>
            execute.command(SQL`INSERT INTO nested VALUES (1)`),
          );

          await pool.execute.command(SQL`INSERT INTO nested VALUES (2)`);
          await transaction.rollback();

          const { rows } = await pool.execute.query(SQL`SELECT id FROM nested`);
          assert.deepStrictEqual(rows, [{ id: 2 }]);
        },
      );

      it(
        'a second commit at the same time is refused and does not end a transaction of someone else',
        withDeadline,
        async () => {
          const single = duckdbPool({
            fileName: file ? path.join(directory, file) : ':memory:',
            maxConnections: 1,
          });
          try {
            await single.execute.command(
              SQL`CREATE TABLE committed (id INTEGER)`,
            );
            for (let id = 0; id < 20; id++) {
              const transaction = single.transaction();
              await transaction.begin();

              const [first, second] = await Promise.allSettled([
                transaction.commit(),
                transaction.commit(),
                single.withTransaction(({ execute }) =>
                  execute.command(SQL`INSERT INTO committed VALUES (${id})`),
                ),
              ]);

              assert.strictEqual(first.status, 'fulfilled');
              assert.strictEqual(second.status, 'rejected');
            }

            const { rows } = await single.execute.query(
              SQL`SELECT count(*) AS count FROM committed`,
            );
            assert.deepStrictEqual(rows, [{ count: 20n }]);
          } finally {
            await single.close();
          }
        },
      );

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

          const secondTransaction = second.withTransaction(
            async (transaction) => {
              await transaction.execute.command(
                SQL`INSERT INTO t VALUES (1, 'b')`,
              );
              secondInserted();
              await hasFirstCommitted;
            },
          );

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
          assert.deepStrictEqual(afterCommitFailure.rows, [
            { id: 1n, name: 'a' },
          ]);
        } finally {
          await first.close();
          await second.close();
        }
      });

      it('a handler error is kept when its ROLLBACK fails', async () => {
        await assert.rejects(
          pool.withTransaction(async (transaction) => {
            await transaction.execute.command(
              SQL`INSERT INTO t VALUES (1, 'a')`,
            );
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
              await transaction.execute.command(
                SQL`INSERT INTO t VALUES (2, 'b')`,
              );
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
            await transaction.execute.command(
              SQL`INSERT INTO t VALUES (1, 'a')`,
            );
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
            await transaction.execute.command(
              SQL`INSERT INTO t VALUES (1, 'a')`,
            );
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

        const result = await pool.execute.query(
          SQL`SELECT id FROM t ORDER BY id`,
        );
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

      it('rows from the native appender commit and roll back with the transaction', async () => {
        const append =
          (id: bigint) => async (transaction: DuckDBTransaction) => {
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
      ])(
        'refuses to commit when the handler catches $failure',
        async ({ fail }) => {
          await assert.rejects(
            pool.withTransaction(async (transaction) => {
              await transaction.execute.command(
                SQL`INSERT INTO t VALUES (1, 'a')`,
              );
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
        },
      );
    },
  );

  it(
    'a rollback after the database could not be opened does nothing, and the transaction can begin later',
    withDeadline,
    async () => {
      const folder = path.join(directory, 'missing');
      const pool = duckdbPool({ fileName: path.join(folder, 'test.duckdb') });
      try {
        const transaction = pool.transaction();
        await assert.rejects(transaction.execute.query(SQL`SELECT 1`));
        await transaction.rollback();

        fs.mkdirSync(folder);
        await transaction.begin();
        await transaction.execute.command(SQL`CREATE TABLE t (id INTEGER)`);
        await transaction.commit();

        await pool.execute.query(SQL`SELECT id FROM t`);
      } finally {
        await pool.close();
      }
    },
  );

  describe('transactions with read-only file database', () => {
    let pool: DuckDBPool;

    beforeEach(async () => {
      const fileName = path.join(directory, 'test.duckdb');
      await createTableWithRow(fileName);
      pool = duckdbPool({ fileName, readonly: true });
    });

    afterEach(() => pool.close());

    it(
      "a transaction reads rows and a write in it is refused with DuckDB's read-only message",
      withDeadline,
      async () => {
        let readInTransaction: unknown;

        await assert.rejects(
          pool.withTransaction(async (transaction) => {
            readInTransaction = (
              await transaction.execute.query(SQL`SELECT id, name FROM t`)
            ).rows;
            await transaction.execute.command(
              SQL`INSERT INTO t VALUES (2, 'b')`,
            );
          }),
          isReadOnlyRefusal,
        );

        assert.deepStrictEqual(readInTransaction, [{ id: 1n, name: 'a' }]);
      },
    );
  });

  const connectClient = async () =>
    (await DuckDBInstance.create(':memory:')).connect();

  const poolKinds = [
    {
      testName: 'with one connection',
      open: () =>
        Promise.resolve(
          duckdbPool({ fileName: ':memory:', maxConnections: 1 }),
        ),
    },
    {
      testName: 'on a supplied client',
      open: async () => duckdbPool({ client: await connectClient() }),
    },
    {
      testName: 'on a supplied connection',
      open: async () =>
        duckdbPool({
          connection: duckdbConnection({
            client: await connectClient(),
            serializer: JSONSerializer,
          }),
        }),
    },
  ];

  describe.each(poolKinds)(
    'a transaction from a pool $testName',
    ({ open }) => {
      const withPool = async (handle: (pool: DuckDBPool) => Promise<void>) => {
        const pool = await open();
        try {
          await pool.execute.command(SQL`CREATE TABLE kept_rows (id INTEGER)`);
          await handle(pool);
        } finally {
          await pool.close({ force: true });
        }
      };

      const insert = ({ execute }: Pick<DuckDBPool, 'execute'>, id: number) =>
        execute.command(
          SQL`INSERT INTO kept_rows VALUES (${SQL.plain(`${id}`)})`,
        );

      const keptRows = async (pool: DuckDBPool) =>
        (
          await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM kept_rows ORDER BY id`,
          )
        ).rows.map(({ id }) => Number(id));

      const assertNextTransactionWorks = async (
        pool: DuckDBPool,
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
            const running = transaction.withTransaction(async () => {
              await transaction.withTransaction(async () => {
                await insert(transaction, 1);
              });
              await insert(transaction, 2);
              if (failure) throw failure;
            });

            if (failure) await assert.rejects(running, failure);
            else await running;

            await assertNextTransactionWorks(pool, expected);
          }),
      );

      it('is over when its withTransaction ends', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await transaction.withTransaction(async () => {
            await insert(transaction, 1);
          });

          await assert.rejects(insert(transaction, 2), InvalidOperationError);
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
          await assertNextTransactionWorks(pool, []);
        }));

      it('applies its timeouts until it ends', () =>
        withPool(async (pool) => {
          const timeoutOf = async ({ execute }: Pick<DuckDBPool, 'execute'>) =>
            (
              await execute.query<{ timeout: number }>(
                SQL`SELECT current_setting('max_execution_time')::INTEGER AS timeout`,
              )
            ).rows[0]!.timeout;
          const transaction = pool.transaction({
            timeouts: { statementMS: 3000 },
          });
          await transaction.begin();
          assert.strictEqual(await timeoutOf(transaction), 3000);
          await insert(transaction, 1);
          await transaction.commit();

          assert.strictEqual(await timeoutOf(pool), 0);
          await assertNextTransactionWorks(pool, [1]);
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
        'leaves nothing behind for the next one when it never began, after %s',
        (end) =>
          withPool(async (pool) => {
            const controller = new AbortController();
            const transaction = pool.transaction({
              abort: { signal: controller.signal },
            });
            await transaction.execute.query(SQL`SELECT 1`);
            await transaction[end]().catch(() => {});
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
          const running = transaction.execute.query(SQL`SELECT 1`);
          await transaction.rollback().catch(() => {});
          await running;

          await assertNextTransactionWorks(pool, []);
        }));

      it('stays usable when a second begin at the same time is refused', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          const [first, second] = await Promise.allSettled([
            transaction.begin(),
            transaction.begin(),
          ]);
          assert.strictEqual(first.status, 'fulfilled');
          assert.strictEqual(second.status, 'rejected');

          await insert(transaction, 1);
          await transaction.commit();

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

      it('rolls back queries that were still running when another one failed', () =>
        withPool(async (pool) => {
          await assert.rejects(
            pool.withTransaction(({ execute }) =>
              Promise.all([
                execute.query(SQL`SELECT error('failed')`),
                ...[1, 2, 3].map((id) =>
                  execute.command(SQL`INSERT INTO kept_rows VALUES (${id})`),
                ),
              ]),
            ),
          );

          await assertNextTransactionWorks(pool, []);
        }));

      it('keeps a query that the previous user of its connection did not wait for', () =>
        withPool(async (pool) => {
          const left: Promise<unknown>[] = [];
          await pool.withConnection(({ execute }) => {
            left.push(
              execute.command(SQL`INSERT INTO kept_rows VALUES (${1})`),
            );
            return Promise.resolve();
          });
          await assert.rejects(
            pool.withTransaction(async () => {
              await Promise.all(left);
              throw new Error('failed');
            }),
          );

          assert.deepStrictEqual(await keptRows(pool), [1]);
        }));

      it('runs statements called at the same time in the order of the calls', () =>
        withPool(async (pool) => {
          const ids = Array.from({ length: 30 }, (_, id) => id);
          await pool.withTransaction(({ execute }) =>
            Promise.all(
              ids.map((id) =>
                execute.command(
                  SQL`INSERT INTO kept_rows SELECT count(*) * 100 + ${id} FROM kept_rows`,
                ),
              ),
            ),
          );

          assert.deepStrictEqual(
            await keptRows(pool),
            ids.map((id) => id * 101),
          );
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
            .withTransaction(async () => {
              await insert(transaction, 1);
              await transaction.commit();
            })
            .then(String, String);

          assert.doesNotMatch(outcome, /out of bounds/);
          await assert.rejects(transaction.begin(), InvalidOperationError);

          await assertNextTransactionWorks(pool, [1]);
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
          await transaction.execute.query(SQL`SELECT 1`);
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
          await transaction.begin();
          await insert(transaction, 1);
          controller.abort(new Error('stopped'));
          await assert.rejects(transaction.commit(), /stopped/);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('does not make the next one read-only when it never began', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({ readonly: true });
          await transaction.execute.query(SQL`SELECT 1`);
          await transaction.rollback().catch(() => {});

          await assertNextTransactionWorks(pool, []);
        }));
    },
  );

  it.each(['client', 'connection'] as const)(
    'a read-only transaction nobody used does not make the next one read-only on a supplied %s',
    async (kind) => {
      const client = await connectClient();
      const pool =
        kind === 'client'
          ? duckdbPool({ client })
          : duckdbPool({
              connection: duckdbConnection({
                client,
                serializer: JSONSerializer,
              }),
            });
      await pool.execute.command(SQL`CREATE TABLE t (id INTEGER)`);

      const unused = pool.transaction({ readonly: true });
      await unused.execute.query(SQL`SELECT 1`);

      await pool.withTransaction(({ execute }) =>
        execute.command(SQL`INSERT INTO t VALUES (1)`),
      );
    },
  );

  it('a transaction can begin after its first query could not open the database', async () => {
    const missing = path.join(directory, 'missing');
    const pool = duckdbPool({
      fileName: path.join(missing, 'test.duckdb'),
      maxConnections: 1,
    });
    try {
      const transaction = pool.transaction();
      await assert.rejects(transaction.execute.query(SQL`SELECT 1`));
      fs.mkdirSync(missing);

      await transaction.begin();
      await transaction.commit();
      await pool.execute.query(SQL`SELECT 1`);
    } finally {
      await pool.close({ force: true });
    }
  });

  it('refuses a transaction when the one open on the client has already failed', async () => {
    const client = await connectClient();
    const pool = duckdbPool({ client });
    await client.run('BEGIN TRANSACTION');
    await assert.rejects(client.run("SELECT error('failed')"));

    await assert.rejects(
      pool.withTransaction(() => Promise.resolve()),
      /already has one open/,
    );

    await client.run('ROLLBACK');
    await pool.withTransaction(() => Promise.resolve());
  });

  it('an ended transaction does not hand out a connection someone else may use', async () => {
    const pool = duckdbPool({ fileName: ':memory:', maxConnections: 1 });
    try {
      const transaction = pool.transaction();
      await transaction.begin();
      await transaction.commit();

      assert.throws(() => transaction.connection, /already completed/);
    } finally {
      await pool.close();
    }
  });

  it.each(['fileName', 'client'] as const)(
    'withTransaction of a pool transaction uses allowNestedTransactions of a pool with %s',
    async (kind) => {
      const transactionOptions = { allowNestedTransactions: true };
      const pool =
        kind === 'client'
          ? duckdbPool({ client: await connectClient(), transactionOptions })
          : duckdbPool({ fileName: ':memory:', transactionOptions });
      try {
        assert.strictEqual(
          await pool
            .transaction()
            .withTransaction(() => Promise.resolve('done')),
          'done',
        );
      } finally {
        await pool.close();
      }
    },
  );
});
