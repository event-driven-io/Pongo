import assert from 'node:assert';
import { afterEach, beforeEach, it } from 'vitest';
import {
  DumboError,
  InvalidOperationError,
  SerializationError,
  SQL,
} from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';
import type { DuckDBTransaction } from './connection';

let pool: DuckDBPool;

beforeEach(async () => {
  pool = duckdbPool({ fileName: ':memory:' });
  await pool.execute.command(
    SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
  );
});

afterEach(async () => {
  await pool.close();
});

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

    const secondTransaction = second.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'b')`);
      secondInserted();
      await hasFirstCommitted;
    });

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
    assert.deepStrictEqual(afterCommitFailure.rows, [{ id: 1n, name: 'a' }]);
  } finally {
    await first.close();
    await second.close();
  }
});

it('a handler error is kept when its ROLLBACK fails', async () => {
  await assert.rejects(
    pool.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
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
        await transaction.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`);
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
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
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
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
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

  const result = await pool.execute.query(SQL`SELECT id FROM t ORDER BY id`);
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
