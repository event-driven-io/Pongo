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

  it('begins again on a connection of its own after begin failed, and rolls it back', async () => {
    const broken = await nativePool.connect();
    await broken.query('BEGIN');
    await assert.rejects(broken.query('SELECT missing_column'));
    broken.release();

    const transaction = pool.transaction();
    await assert.rejects(transaction.begin(), /current transaction is aborted/);
    await nativePool.query('ROLLBACK');

    await transaction.begin();
    assert.strictEqual(nativePool.idleCount, 0);
    assert.strictEqual(nativeClient.getTransactionStatus(), 'T');
    await transaction.rollback();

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
});
