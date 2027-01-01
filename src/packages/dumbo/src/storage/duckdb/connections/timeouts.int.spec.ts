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
      pool.withConnection(({ execute }) => execute.query(slowQuery), {
        timeouts: { statementMS: 50 },
      }),
      QueryCanceledError,
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('turns the timeout off with zero', async () => {
    await pool.withConnection(
      async (connection) => assert.equal(await timeoutOf(connection), 0),
      { timeouts: { statementMS: 0 } },
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('keeps the timeout of a connection around a transaction with its own', async () => {
    await pool.withConnection(
      async (connection) => {
        assert.equal(await timeoutOf(connection), 500);
        await connection.withTransaction(
          async (transaction) =>
            assert.equal(await timeoutOf(transaction), 3000),
          { timeouts: { statementMS: 3000 } },
        );
        assert.equal(await timeoutOf(connection), 500);
      },
      { timeouts: { statementMS: 500 } },
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('applies the timeouts of a connection until it is closed', async () => {
    const connection = await pool.connection({ timeouts: { statementMS: 50 } });
    assert.equal(await timeoutOf(connection), 50);
    await connection.close();
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('does not touch the next user of a connection that is closed twice', async () => {
    const first = await pool.connection({ timeouts: { statementMS: 50 } });
    await first.close();
    const second = await pool.connection({ timeouts: { statementMS: 60 } });
    await first.close();
    assert.equal(await timeoutOf(second), 60);
    await second.close();
  });

  it('gives the connection back when its timeouts are refused', async () => {
    for (let attempt = 0; attempt < 2; attempt++)
      await assert.rejects(
        pool.connection({ timeouts: { statementMS: -1 } }),
        InvalidOperationError,
      );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('refuses timeouts for a single query, command or batch', async () => {
    const options = { timeouts: { statementMS: 50 } };
    const refusesIn = async ({ execute }: Pick<DuckDBPool, 'execute'>) => {
      await assert.rejects(
        // @ts-expect-error the timeout belongs to the whole connection
        execute.query(SQL`SELECT 1`, options),
        InvalidOperationError,
      );
      await assert.rejects(
        // @ts-expect-error the timeout belongs to the whole connection
        execute.command(SQL`SELECT 1`, options),
        InvalidOperationError,
      );
      await assert.rejects(
        // @ts-expect-error the timeout belongs to the whole connection
        execute.batchQuery([SQL`SELECT 1`], options),
        InvalidOperationError,
      );
      await assert.rejects(
        // @ts-expect-error the timeout belongs to the whole connection
        execute.batchCommand([SQL`SELECT 1`], options),
        InvalidOperationError,
      );
      await assert.rejects(
        // @ts-expect-error the timeout belongs to the whole connection
        execute.explain(SQL`SELECT 1`, options),
        InvalidOperationError,
      );
    };

    await refusesIn(pool);
    await pool.withConnection(refusesIn);
    await pool.withTransaction(refusesIn);
  });

  it('refuses timeouts for a nested transaction', async () => {
    const options = { timeouts: { statementMS: 20 } };
    await assert.rejects(
      pool.withTransaction(
        (transaction) =>
          // @ts-expect-error the timeout belongs to the whole connection
          transaction.withTransaction(() => Promise.resolve(), options),
        { allowNestedTransactions: true },
      ),
      InvalidOperationError,
    );
    await assert.rejects(
      pool.withTransaction(
        ({ connection }) =>
          connection.withTransaction(() => Promise.resolve(), options),
        { allowNestedTransactions: true },
      ),
      InvalidOperationError,
    );
  });

  it('applies scope timeouts to a pool created from an existing connection', async () => {
    await pool.withConnection(async (connection) => {
      await duckdbPool({ connection }).withConnection(
        async (scoped) => assert.equal(await timeoutOf(scoped), 50),
        { timeouts: { statementMS: 50 } },
      );
      assert.equal(await timeoutOf(connection), 4000);

      const scoped = await duckdbPool({ connection }).connection({
        timeouts: { statementMS: 60 },
      });
      assert.equal(await timeoutOf(scoped), 60);
      await scoped.close();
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

  it.each([
    {
      place: 'a transaction',
      run: () =>
        pool.withTransaction(({ execute }) => execute.query(slowQuery), {
          timeouts: { statementMS: 20 },
        }),
    },
    {
      place: 'a transaction started with SQL',
      run: () =>
        pool.withConnection(
          async ({ execute }) => {
            await execute.command(SQL`BEGIN TRANSACTION`);
            try {
              await execute.query(slowQuery);
            } finally {
              await execute.command(SQL`ROLLBACK`);
            }
          },
          { timeouts: { statementMS: 20 } },
        ),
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

  it('applies the migration timeout when only the history is read', async () => {
    const migrator = (timeouts: { statementMS: number }) =>
      schemaComponentMigrator({
        pool,
        component: schemaComponent('numbers', {
          migrations: () => [
            sqlMigration('create', [SQL`CREATE TABLE numbers (id INTEGER)`]),
          ],
        }),
        timeouts,
      });
    await migrator({ statementMS: 30_000 }).migrate();

    await migrator({ statementMS: 30_000 }).ensureMigrated();
    await assert.rejects(
      migrator({ statementMS: -1 }).ensureMigrated(),
      InvalidOperationError,
    );
    assert.equal(await timeoutOf(pool), 4000);
  });

  it('keeps the timeout a provided client already has', async () => {
    const client = await connectClient();
    await client.run('SET SESSION max_execution_time = 700');
    const provided = duckdbPool({ client });

    await provided.withConnection(
      async (connection) => assert.equal(await timeoutOf(connection), 50),
      { timeouts: { statementMS: 50 } },
    );
    await provided.withTransaction(
      async (transaction) => assert.equal(await timeoutOf(transaction), 60),
      { timeouts: { statementMS: 60 } },
    );

    assert.equal(await clientTimeout(client), 700);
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
        pool.withConnection(() => Promise.resolve(), { timeouts }),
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
          transaction.withTransaction(({ execute }) =>
            execute.query(slowQuery),
          ),
        {
          allowNestedTransactions: true,
          timeouts: { statementMS: 30_000 },
        },
      ),
      QueryCanceledError,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await closed.close({ force: true });
    await running;
  });

  it('rejects a lock timeout, which DuckDB does not have', async () => {
    await assert.rejects(
      pool.withConnection(() => Promise.resolve(), {
        // @ts-expect-error DuckDB has only a statement timeout
        timeouts: { lockMS: 50 },
      }),
      InvalidOperationError,
    );
  });

  it('rejects pool defaults for an existing connection or client', async () => {
    const client = await connectClient();
    const connection = duckdbConnection({ client, serializer: JSONSerializer });
    const timeouts = { statementMS: 50 };

    assert.throws(
      // @ts-expect-error the connection already has its own defaults
      () => duckdbPool({ connection, timeouts }),
      InvalidOperationError,
    );
    assert.throws(
      // @ts-expect-error the client already has its own timeout
      () => duckdbPool({ client, timeouts }),
      InvalidOperationError,
    );
    assert.throws(
      () =>
        // @ts-expect-error the client already has its own timeout
        duckdbConnection({ client, timeouts, serializer: JSONSerializer }),
      InvalidOperationError,
    );
    client.closeSync();
  });
});
