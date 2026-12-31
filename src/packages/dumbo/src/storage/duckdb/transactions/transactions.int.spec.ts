import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  DumboError,
  InvalidOperationError,
  SerializationError,
  SQL,
} from '../../../core';
import type { DuckDBTransaction } from '../connections/connection';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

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
});
