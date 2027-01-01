import { DuckDBInstance } from '@duckdb/node-api';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  InvalidOperationError,
  JSONSerializer,
  QueryCanceledError,
  schemaComponent,
  schemaComponentMigrator,
  single,
  SQL,
  sqlMigration,
  type SQLExecutor,
} from '../../../core';
import {
  duckdbConnection,
  duckdbPool,
  type DuckDBClient,
  type DuckDBPool,
} from '../../../duckdb';

const slowQuery = SQL`SELECT count(*) FROM range(1000000) a, range(100000) b WHERE (a.range * b.range) % 7 = 3`;

const timeoutSQL = SQL`SELECT current_setting('max_execution_time')::INTEGER AS timeout`;

const timeoutOf = async ({
  execute,
}: {
  execute: Pick<SQLExecutor, 'query'>;
}) => (await single(execute.query<{ timeout: number }>(timeoutSQL))).timeout;

const connectClient = async (): Promise<DuckDBClient> =>
  (await DuckDBInstance.create(':memory:')).connect();

const clientTimeout = async (client: DuckDBClient) =>
  (
    await client.runAndReadAll(
      `SELECT current_setting('max_execution_time')::INTEGER AS timeout`,
    )
  ).getRowObjects()[0]!.timeout;

describe('DuckDB timeout options', () => {
  let pool: DuckDBPool;

  beforeEach(() => {
    pool = duckdbPool({
      fileName: ':memory:',
      maxConnections: 1,
      timeouts: { statementMS: 4000 },
    });
  });

  afterEach(() => pool.close({ force: true }));

  it('applies pool defaults and restores them after a query override', async () => {
    assert.equal(await timeoutOf(pool), 4000);
    assert.equal(
      (
        await single(
          pool.execute.query<{ timeout: number }>(timeoutSQL, {
            timeouts: { statementMS: 1000 },
          }),
        )
      ).timeout,
      1000,
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('applies pool defaults to each connection', async () => {
    const several = duckdbPool({
      fileName: ':memory:',
      maxConnections: 2,
      timeouts: { statementMS: 500 },
    });
    try {
      const both = await Promise.all([
        several.withConnection(async (first) => [
          await timeoutOf(first),
          await several.withConnection(timeoutOf),
        ]),
      ]);
      assert.deepEqual(both, [[500, 500]]);
    } finally {
      await several.close();
    }
  });

  it('cancels a query that runs longer and keeps the connection usable', async () => {
    await assert.rejects(
      pool.execute.query(slowQuery, { timeouts: { statementMS: 50 } }),
      QueryCanceledError,
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('turns the timeout off with zero', async () => {
    const { timeout } = await single(
      pool.execute.query<{ timeout: number }>(timeoutSQL, {
        timeouts: { statementMS: 0 },
      }),
    );
    assert.equal(timeout, 0);
  });

  it('applies the timeout to a batch and restores it after the batch', async () => {
    const results = await pool.execute.batchQuery([timeoutSQL, timeoutSQL], {
      timeouts: { statementMS: 50 },
    });
    assert.deepEqual(
      results.map(({ rows }) => rows),
      [[{ timeout: 50 }], [{ timeout: 50 }]],
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('preserves connection and transaction scopes around a nested query override', async () => {
    await pool.withConnection(
      async (connection) => {
        assert.equal(await timeoutOf(connection), 500);
        await connection.withTransaction(
          async (transaction) => {
            assert.equal(await timeoutOf(transaction), 3000);
            const { timeout } = await single(
              transaction.execute.query<{ timeout: number }>(timeoutSQL, {
                timeouts: { statementMS: 20 },
              }),
            );
            assert.equal(timeout, 20);
            assert.equal(await timeoutOf(transaction), 3000);
          },
          { timeouts: { statementMS: 3000 } },
        );
        assert.equal(await timeoutOf(connection), 500);
      },
      { timeouts: { statementMS: 500 } },
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('gives each of parallel queries on one connection its own timeout', async () => {
    await pool.withConnection(async ({ execute }) => {
      const wanted = [10, undefined, 20, undefined, 30, 40, undefined];
      const results = await Promise.all(
        wanted.map((statementMS) =>
          single(
            execute.query<{ timeout: number }>(timeoutSQL, {
              timeouts: { statementMS },
            }),
          ),
        ),
      );
      assert.deepEqual(
        results.map(({ timeout }) => timeout),
        wanted.map((statementMS) => statementMS ?? 4000),
      );
    });
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('applies scope timeouts to a pool created from an existing connection', async () => {
    await pool.withConnection(async (connection) => {
      await duckdbPool({ connection }).withConnection(
        async (scoped) => assert.equal(await timeoutOf(scoped), 50),
        { timeouts: { statementMS: 50 } },
      );
      assert.equal(await timeoutOf(connection), 4000);
    });
  });

  it('merges transaction defaults with the options of the transaction', async () => {
    const configured = duckdbPool({
      fileName: ':memory:',
      transactionOptions: { timeouts: { statementMS: 3000 } },
    });
    try {
      await configured.withTransaction(
        async (transaction) => assert.equal(await timeoutOf(transaction), 3000),
        { timeouts: { statementMS: undefined } },
      );
      const transaction = configured.transaction();
      await transaction.begin();
      assert.equal(await timeoutOf(transaction), 3000);
      await transaction.commit();
      assert.equal(await timeoutOf(configured), 0);
    } finally {
      await configured.close();
    }
  });

  it.each(['transaction', 'connection'] as const)(
    'restores the outer timeout after a nested override through the %s',
    async (source) => {
      await pool.withTransaction(
        async (transaction) => {
          const factory =
            source === 'transaction' ? transaction : transaction.connection;
          await factory.withTransaction(
            async (nested) => assert.equal(await timeoutOf(nested), 20),
            { timeouts: { statementMS: 20 } },
          );
          assert.equal(await timeoutOf(transaction), 100);
        },
        { allowNestedTransactions: true, timeouts: { statementMS: 100 } },
      );
    },
  );

  const failing = { statementMS: 20 };

  it.each([
    {
      place: 'a query in a transaction',
      run: () =>
        pool.withTransaction(({ execute }) =>
          execute.query(slowQuery, { timeouts: failing }),
        ),
    },
    {
      place: 'a transaction',
      run: () =>
        pool.withTransaction(({ execute }) => execute.query(slowQuery), {
          timeouts: failing,
        }),
    },
    {
      place: 'a nested transaction',
      run: () =>
        pool.withTransaction(
          (transaction) =>
            transaction.withTransaction(
              ({ execute }) => execute.query(slowQuery),
              { timeouts: failing },
            ),
          { allowNestedTransactions: true },
        ),
    },
    {
      place: 'a query in a transaction with its own timeout',
      run: () =>
        pool.withTransaction(
          ({ execute }) => execute.query(slowQuery, { timeouts: failing }),
          { timeouts: { statementMS: 3000 } },
        ),
    },
    {
      place: 'a transaction started with SQL',
      run: () =>
        pool.withConnection(async ({ execute }) => {
          await execute.command(SQL`BEGIN TRANSACTION`);
          try {
            await execute.query(slowQuery, { timeouts: failing });
          } finally {
            await execute.command(SQL`ROLLBACK`);
          }
        }),
    },
  ])(
    'restores the pool default after $place ran out of time',
    async ({ run }) => {
      await assert.rejects(run(), QueryCanceledError);
      assert.equal(await timeoutOf(pool), 4000);
    },
  );

  it('cancels a migration with the migration timeout and permits a retry', async () => {
    const migrator = (timeouts: { statementMS: number } | undefined) =>
      schemaComponentMigrator({
        pool,
        component: schemaComponent('numbers', {
          migrations: () => [
            sqlMigration('fill', [
              SQL`CREATE TABLE numbers AS SELECT count(*) AS n FROM range(20000) a, range(20000) b WHERE (a.range * b.range) % 7 = 3`,
            ]),
          ],
        }),
        timeouts,
      });

    await assert.rejects(
      migrator({ statementMS: 20 }).migrate(),
      QueryCanceledError,
    );
    await migrator({ statementMS: 30_000 }).migrate();

    assert.equal(await timeoutOf(pool), 4000);
  });

  it('puts the timeout of a provided client back when the pool closes', async () => {
    const client = await connectClient();
    await client.run('SET SESSION max_execution_time = 700');
    const provided = duckdbPool({ client, timeouts: { statementMS: 75 } });

    assert.equal(await timeoutOf(provided), 75);
    await provided.close();

    assert.equal(await clientTimeout(client), 700);
    client.closeSync();
  });

  it('keeps the timeout a provided client already has', async () => {
    const client = await connectClient();
    await client.run('SET SESSION max_execution_time = 700');
    const provided = duckdbPool({ client });

    await provided.execute.query(SQL`SELECT 1`, {
      timeouts: { statementMS: 50 },
    });
    await provided.withTransaction(
      async (transaction) => assert.equal(await timeoutOf(transaction), 60),
      { timeouts: { statementMS: 60 } },
    );

    assert.equal(await clientTimeout(client), 700);
    client.closeSync();
  });

  it('applies the timeout to a provided client once its failed transaction is rolled back', async () => {
    const client = await connectClient();
    await client.run('BEGIN TRANSACTION');
    await assert.rejects(client.run("SELECT error('failed')"));
    const provided = duckdbPool({ client, timeouts: { statementMS: 75 } });

    await assert.rejects(timeoutOf(provided), InvalidOperationError);
    await client.run('ROLLBACK');

    assert.equal(await timeoutOf(provided), 75);
    client.closeSync();
  });

  it.each([-1, 1.5, 2147483648])(
    'rejects %d as a timeout',
    async (statementMS) => {
      const timeouts = { statementMS };
      assert.throws(
        () => duckdbPool({ fileName: ':memory:', timeouts }),
        InvalidOperationError,
      );
      await assert.rejects(
        pool.execute.query(SQL`SELECT 1`, { timeouts }),
        InvalidOperationError,
      );
      await assert.rejects(
        pool.withTransaction(() => Promise.resolve(), { timeouts }),
        InvalidOperationError,
      );
    },
  );

  it('applies the timeout to a read-only pool', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
    const fileName = path.join(directory, 'test.duckdb');
    const writer = duckdbPool({ fileName });
    await writer.execute.command(SQL`CREATE TABLE t (id INTEGER)`);
    await writer.close();
    const reader = duckdbPool({
      fileName,
      readonly: true,
      timeouts: { statementMS: 50 },
    });
    try {
      await assert.rejects(reader.execute.query(slowQuery), QueryCanceledError);
    } finally {
      await reader.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('reports the cancelled query when its connection is closed by force in a nested transaction', async () => {
    const closed = duckdbPool({ fileName: ':memory:' });
    const running = assert.rejects(
      closed.withTransaction(
        (transaction) =>
          transaction.withTransaction(
            ({ execute }) => execute.query(slowQuery),
            { timeouts: { statementMS: 30_000 } },
          ),
        { allowNestedTransactions: true },
      ),
      QueryCanceledError,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await closed.close({ force: true });
    await running;
  });

  it('rejects a lock timeout, which DuckDB does not have', async () => {
    await assert.rejects(
      pool.execute.query(SQL`SELECT 1`, {
        // @ts-expect-error DuckDB has only a statement timeout
        timeouts: { lockMS: 50 },
      }),
      InvalidOperationError,
    );
  });

  it('rejects pool defaults for an existing connection', async () => {
    const client = await connectClient();
    const connection = duckdbConnection({ client, serializer: JSONSerializer });

    assert.throws(
      // @ts-expect-error the connection already has its own defaults
      () => duckdbPool({ connection, timeouts: { statementMS: 50 } }),
      InvalidOperationError,
    );
    client.closeSync();
  });
});
