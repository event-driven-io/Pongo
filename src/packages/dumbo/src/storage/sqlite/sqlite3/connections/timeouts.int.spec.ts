import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  InvalidOperationError,
  JSONSerializer,
  LockNotAvailableError,
  schemaComponent,
  schemaComponentMigrator,
  single,
  SQL,
  sqlMigration,
} from '../../../../core';
import { sqlite3Client, sqlite3Pool } from '..';

describe('SQLite driver timeout options', () => {
  let directory: string;
  let fileName: string;
  let pool: ReturnType<typeof sqlite3Pool>;

  const busyTimeout = async (source = pool) =>
    (
      await single(
        source.execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
      )
    ).timeout;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'pongo-timeouts-'));
    fileName = join(directory, 'database.db');
    pool = sqlite3Pool({
      fileName,
      singleton: true,
      timeouts: { busyMS: 2000 },
    });
  });

  afterEach(async () => {
    await pool.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('applies the pool busy timeout when the connection opens', async () => {
    assert.equal(await busyTimeout(), 2000);
  });

  it('gives the busy timeout precedence over the busy_timeout pragma option', async () => {
    const configured = sqlite3Pool({
      fileName,
      singleton: true,
      pragmaOptions: { busy_timeout: 300 },
      timeouts: { busyMS: 150 },
    });
    try {
      assert.equal(await busyTimeout(configured), 150);
    } finally {
      await configured.close();
    }
  });

  it('applies the busy timeout to a provided client', async () => {
    const client = sqlite3Client({ fileName, serializer: JSONSerializer });
    const provided = sqlite3Pool({
      client,
      singleton: true,
      timeouts: { busyMS: 75 },
    });
    try {
      assert.equal(await busyTimeout(provided), 75);
    } finally {
      await provided.close();
      await client.close();
    }
  });

  it('can disable busy retries with a zero busy timeout', async () => {
    const disabled = sqlite3Pool({
      fileName,
      singleton: true,
      timeouts: { busyMS: 0 },
    });
    try {
      assert.equal(await busyTimeout(disabled), 0);
    } finally {
      await disabled.close();
    }
  });

  it('bounds a blocked migration with the busy timeout of its pool and permits a retry', async () => {
    await pool.execute.command(SQL`CREATE TABLE messages (id INTEGER)`);
    const migrationPool = sqlite3Pool({
      fileName,
      singleton: true,
      timeouts: { busyMS: 50 },
    });
    const migrator = schemaComponentMigrator({
      pool: migrationPool,
      component: schemaComponent('messages', {
        migrations: () => [
          sqlMigration('alter', [
            SQL`ALTER TABLE messages ADD COLUMN version INTEGER`,
          ]),
        ],
      }),
    });
    try {
      await pool.withTransaction(async (transaction) => {
        await transaction.execute.command(SQL`INSERT INTO messages VALUES (1)`);
        const startedAt = performance.now();
        await assert.rejects(migrator.migrate(), LockNotAvailableError);
        assert.ok(performance.now() - startedAt < 1500);
      });
      await migrator.migrate();
    } finally {
      await migrationPool.close();
    }
  });

  it('rejects timeouts for a single query or command', async () => {
    const options = { timeouts: { busyMS: 50 } };
    await assert.rejects(
      // @ts-expect-error sqlite3 supports busyMS only as a connection default
      pool.execute.query(SQL`SELECT 1`, options),
      InvalidOperationError,
    );
    await assert.rejects(
      // @ts-expect-error sqlite3 supports busyMS only as a connection default
      pool.execute.batchQuery([SQL`SELECT 1`], options),
      InvalidOperationError,
    );
    await assert.rejects(
      // @ts-expect-error sqlite3 supports busyMS only as a connection default
      pool.execute.command(SQL`CREATE TABLE items (id INTEGER)`, options),
      InvalidOperationError,
    );
    await assert.rejects(
      pool.execute.batchCommand(
        [SQL`CREATE TABLE items (id INTEGER)`],
        // @ts-expect-error sqlite3 supports busyMS only as a connection default
        options,
      ),
      InvalidOperationError,
    );
    assert.equal(await busyTimeout(), 2000);
  });

  it('rejects timeouts for a connection scope', async () => {
    await assert.rejects(
      pool.withConnection(
        (connection) => connection.execute.query(SQL`SELECT 1`),
        // @ts-expect-error sqlite3 supports busyMS only as a connection default
        { timeouts: { busyMS: 50 } },
      ),
      InvalidOperationError,
    );
    await assert.rejects(
      // @ts-expect-error sqlite3 supports busyMS only as a connection default
      pool.connection({ timeouts: { busyMS: 50 } }),
      InvalidOperationError,
    );
  });

  it('rejects timeouts for a transaction', async () => {
    await assert.rejects(
      pool.withTransaction(
        (transaction) => transaction.execute.query(SQL`SELECT 1`),
        // @ts-expect-error sqlite3 supports busyMS only as a connection default
        { timeouts: { busyMS: 50 } },
      ),
      InvalidOperationError,
    );
    await assert.rejects(
      pool.withTransaction(
        (transaction) =>
          transaction.withTransaction(
            (nested) => nested.execute.query(SQL`SELECT 1`),
            // @ts-expect-error sqlite3 supports busyMS only as a connection default
            { timeouts: { busyMS: 50 } },
          ),
        { allowNestedTransactions: true, useSavepoints: true },
      ),
      InvalidOperationError,
    );
  });

  it('rejects default transaction timeouts', async () => {
    const configured = sqlite3Pool({
      fileName,
      singleton: true,
      transactionOptions: {
        // @ts-expect-error sqlite3 supports busyMS only as a connection default
        timeouts: { busyMS: 50 },
      },
    });
    try {
      await assert.rejects(
        configured.withTransaction((transaction) =>
          transaction.execute.query(SQL`SELECT 1`),
        ),
        InvalidOperationError,
      );
    } finally {
      await configured.close();
    }
  });

  it('rejects migration timeouts', async () => {
    const component = schemaComponent('items', {
      migrations: () => [
        sqlMigration('create', [SQL`CREATE TABLE items (id INTEGER)`]),
      ],
    });

    await assert.rejects(
      schemaComponentMigrator({
        pool,
        component,
        // @ts-expect-error sqlite3 supports busyMS only as a connection default
        timeouts: { busyMS: 50 },
      }).migrate(),
      InvalidOperationError,
    );
    await assert.rejects(
      schemaComponentMigrator({ pool, component }).migrate({
        // @ts-expect-error sqlite3 supports busyMS only as a connection default
        timeouts: { busyMS: 50 },
      }),
      InvalidOperationError,
    );
    assert.equal(await busyTimeout(), 2000);
  });

  it('rejects invalid busy timeouts when the pool is created', () => {
    assert.throws(
      () => sqlite3Pool({ fileName, timeouts: { busyMS: -1 } }),
      InvalidOperationError,
    );
    assert.throws(
      // @ts-expect-error sqlite3 has no statement timeout
      () => sqlite3Pool({ fileName, timeouts: { statementMS: 10 } }),
      InvalidOperationError,
    );
  });
});
