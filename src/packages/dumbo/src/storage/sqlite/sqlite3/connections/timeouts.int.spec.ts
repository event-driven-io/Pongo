import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  JSONSerializer,
  LockNotAvailableError,
  schemaComponent,
  single,
  SQL,
  sqlMigration,
} from '../../../../core';
import {
  sqlite3Client,
  sqlite3Connection,
  sqlite3Pool,
  SQLite3DriverType,
} from '..';
import { sqliteSingletonConnectionPool } from '../../core';
import { schemaComponentMigrator } from '../../../../core';

describe('SQLite driver timeout options', () => {
  let directory: string;
  let fileName: string;
  let pool: ReturnType<typeof sqlite3Pool>;

  const busyTimeout = async () =>
    (
      await single(
        pool.execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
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

  it('applies a connection default and restores it after a query override', async () => {
    assert.equal(await busyTimeout(), 2000);
    const result = await single(
      pool.execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`, {
        timeouts: { busyMS: 50 },
      }),
    );
    assert.equal(result.timeout, 50);
    assert.equal(await busyTimeout(), 2000);
  });

  it('supports connection overrides through the existing generic SQLite pool constructor', async () => {
    const genericPool = sqliteSingletonConnectionPool({
      driverType: SQLite3DriverType,
      singleton: true,
      sqliteConnectionFactory: (options) =>
        sqlite3Connection({ ...options, serializer: JSONSerializer }),
      connectionOptions: { fileName, timeouts: { busyMS: 2000 } },
    });
    try {
      const observed = await genericPool.withConnection(
        async ({ execute }) =>
          (
            await single(
              execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
            )
          ).timeout,
        { timeouts: { busyMS: 50 } },
      );
      assert.equal(observed, 50);
      assert.equal(
        (
          await single(
            genericPool.execute.query<{ timeout: number }>(
              SQL`PRAGMA busy_timeout`,
            ),
          )
        ).timeout,
        2000,
      );
    } finally {
      await genericPool.close();
    }
  });

  it('isolates overlapping overrides through the existing generic SQLite pool constructor', async () => {
    const genericPool = sqliteSingletonConnectionPool({
      driverType: SQLite3DriverType,
      singleton: true,
      sqliteConnectionFactory: (options) =>
        sqlite3Connection({ ...options, serializer: JSONSerializer }),
      connectionOptions: { fileName, timeouts: { busyMS: 2000 } },
    });
    const entered = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const releaseSecond = Promise.withResolvers<void>();
    const first = genericPool.withConnection(
      async () => {
        entered.resolve();
        await releaseFirst.promise;
      },
      { timeouts: { busyMS: 50 } },
    );
    await entered.promise;
    const second = genericPool.withConnection(
      async ({ execute }) => {
        await releaseSecond.promise;
        return (
          await single(
            execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
          )
        ).timeout;
      },
      { timeouts: { busyMS: 100 } },
    );
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      releaseFirst.resolve();
      await first;
      releaseSecond.resolve();
      assert.equal(await second, 100);
      assert.equal(
        (
          await single(
            genericPool.execute.query<{ timeout: number }>(
              SQL`PRAGMA busy_timeout`,
            ),
          )
        ).timeout,
        2000,
      );
    } finally {
      releaseFirst.resolve();
      releaseSecond.resolve();
      await Promise.allSettled([first, second]);
      await genericPool.close();
    }
  });

  it('keeps a default transaction timeout out of unrelated queries', async () => {
    const configured = sqlite3Pool({
      fileName,
      singleton: true,
      timeouts: { busyMS: 2000 },
      transactionOptions: { timeouts: { busyMS: 50 } },
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const transaction = configured.withTransaction(async ({ execute }) => {
      assert.equal(
        (
          await single(
            execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
          )
        ).timeout,
        50,
      );
      entered.resolve();
      await release.promise;
    });
    try {
      await entered.promise;
      const unrelated = configured.execute.query<{ timeout: number }>(
        SQL`PRAGMA busy_timeout`,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      release.resolve();
      await transaction;
      assert.equal((await single(unrelated)).timeout, 2000);
    } finally {
      release.resolve();
      await transaction;
      await configured.close();
    }
  });

  it('keeps a new timeout scope out of a readonly callback that has already started', async () => {
    assert.equal(await busyTimeout(), 2000);
    const reading = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    const scoped = Promise.withResolvers<void>();
    const releaseScope = Promise.withResolvers<void>();
    const read = pool.withConnection(
      async ({ execute }) => {
        reading.resolve();
        await releaseRead.promise;
        return (
          await single(
            execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
          )
        ).timeout;
      },
      { readonly: true },
    );
    await reading.promise;
    const override = pool.withConnection(
      async ({ execute }) => {
        scoped.resolve();
        await releaseScope.promise;
        return (
          await single(
            execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
          )
        ).timeout;
      },
      { timeouts: { busyMS: 50 } },
    );
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        scoped.promise,
        new Promise<void>((resolve) => {
          deadline = setTimeout(resolve, 50);
        }),
      ]);
      releaseRead.resolve();
      const observed = await read;
      await scoped.promise;
      releaseScope.resolve();
      assert.equal(await override, 50);
      assert.equal(observed, 2000);
      assert.equal(await busyTimeout(), 2000);
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
      releaseRead.resolve();
      releaseScope.resolve();
      await Promise.allSettled([read, override]);
    }
  });

  it('applies nested timeout overrides through the pool and connection', async () => {
    await pool.withTransaction(
      async (outer) => {
        for (const factory of [pool, outer.connection]) {
          await factory.withTransaction(
            async ({ execute }) => {
              assert.equal(
                (
                  await single(
                    execute.query<{ timeout: number }>(
                      SQL`PRAGMA busy_timeout`,
                    ),
                  )
                ).timeout,
                20,
              );
            },
            { timeouts: { busyMS: 20 } },
          );
          assert.equal(
            (
              await single(
                outer.execute.query<{ timeout: number }>(
                  SQL`PRAGMA busy_timeout`,
                ),
              )
            ).timeout,
            100,
          );
        }
      },
      {
        allowNestedTransactions: true,
        useSavepoints: true,
        timeouts: { busyMS: 100 },
      },
    );
    assert.equal(await busyTimeout(), 2000);
  });

  it('starts a previously obtained transaction through the connection factory', async () => {
    const connection = sqlite3Connection({
      fileName,
      serializer: JSONSerializer,
    });
    try {
      connection.transaction({ timeouts: { busyMS: 100 } });
      await connection.withTransaction(async ({ execute }) => {
        assert.equal(
          (
            await single(
              execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
            )
          ).timeout,
          100,
        );
      });
    } finally {
      await connection.close();
    }
  });

  it('inherits the outer transaction timeout when a nested connection call has no override', async () => {
    const configured = sqlite3Pool({
      fileName,
      singleton: true,
      transactionOptions: {
        allowNestedTransactions: true,
        useSavepoints: true,
        timeouts: { busyMS: 500 },
      },
    });
    try {
      await configured.withTransaction(
        async (outer) => {
          await outer.connection.withTransaction(async ({ execute }) => {
            assert.equal(
              (
                await single(
                  execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
                )
              ).timeout,
              100,
            );
          });
        },
        { timeouts: { busyMS: 100 } },
      );
    } finally {
      await configured.close();
    }
  });

  it('preserves connection and transaction scopes around a nested query override', async () => {
    await pool.withConnection(
      async (connection) => {
        assert.equal(
          (
            await single(
              connection.execute.query<{ timeout: number }>(
                SQL`PRAGMA busy_timeout`,
              ),
            )
          ).timeout,
          500,
        );
        await connection.withTransaction(
          async (transaction) => {
            assert.equal(
              (
                await single(
                  transaction.execute.query<{ timeout: number }>(
                    SQL`PRAGMA busy_timeout`,
                  ),
                )
              ).timeout,
              100,
            );
            assert.equal(
              (
                await single(
                  transaction.execute.query<{ timeout: number }>(
                    SQL`PRAGMA busy_timeout`,
                    { timeouts: { busyMS: 20 } },
                  ),
                )
              ).timeout,
              20,
            );
          },
          { timeouts: { busyMS: 100 } },
        );
        assert.equal(
          (
            await single(
              connection.execute.query<{ timeout: number }>(
                SQL`PRAGMA busy_timeout`,
              ),
            )
          ).timeout,
          500,
        );
      },
      { timeouts: { busyMS: 500 } },
    );
    assert.equal(await busyTimeout(), 2000);
  });

  it('applies a migration busy timeout and restores the connection default', async () => {
    const component = schemaComponent('observations', {
      migrations: () => [
        sqlMigration('observe', [
          SQL`CREATE TABLE observations AS SELECT * FROM pragma_busy_timeout`,
        ]),
      ],
    });
    await schemaComponentMigrator({
      pool,
      component,
      timeouts: { busyMS: 500 },
    }).migrate({ timeouts: { busyMS: 50 } });

    assert.equal(
      (
        await single(
          pool.execute.query<{ timeout: number }>(
            SQL`SELECT * FROM observations`,
          ),
        )
      ).timeout,
      50,
    );
    assert.equal(await busyTimeout(), 2000);
  });

  it('bounds a blocked migration with its busy timeout and permits a retry', async () => {
    await pool.execute.command(SQL`CREATE TABLE messages (id INTEGER)`);
    const blocker = sqlite3Pool({ fileName, singleton: true });
    const migrator = schemaComponentMigrator({
      pool,
      component: schemaComponent('messages', {
        migrations: () => [
          sqlMigration('alter', [
            SQL`ALTER TABLE messages ADD COLUMN version INTEGER`,
          ]),
        ],
      }),
    });
    try {
      await blocker.withTransaction(async (transaction) => {
        await transaction.execute.command(SQL`INSERT INTO messages VALUES (1)`);
        const startedAt = performance.now();
        await assert.rejects(
          migrator.migrate({ timeouts: { busyMS: 50 } }),
          LockNotAvailableError,
        );
        assert.ok(performance.now() - startedAt < 1500);
        assert.equal(await busyTimeout(), 2000);
      });
      await migrator.migrate({ timeouts: { busyMS: 50 } });
      assert.equal(await busyTimeout(), 2000);
    } finally {
      await blocker.close();
    }
  });

  it('restores the connection default after a migration fails', async () => {
    const migrator = schemaComponentMigrator({
      pool,
      component: schemaComponent('invalid', {
        migrations: () => [
          sqlMigration('invalid', [SQL`INSERT INTO missing_table VALUES (1)`]),
        ],
      }),
    });

    await assert.rejects(migrator.migrate({ timeouts: { busyMS: 50 } }));
    assert.equal(await busyTimeout(), 2000);
  });

  it('keeps a temporary busy timeout out of a concurrent operation on the same connection', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const temporary = pool.withConnection(
      async () => {
        entered.resolve();
        await release.promise;
      },
      { timeouts: { busyMS: 50 } },
    );
    await entered.promise;
    try {
      const concurrent = busyTimeout();
      await new Promise<void>((resolve) => setImmediate(resolve));
      release.resolve();
      await temporary;
      assert.equal(await concurrent, 2000);
    } finally {
      release.resolve();
      await temporary;
    }
  });

  it('applies and restores an override on the direct client', async () => {
    const client = sqlite3Client({
      fileName,
      serializer: JSONSerializer,
      timeouts: { busyMS: 2000 },
    });
    try {
      await client.connect();
      assert.equal(
        (
          await single(
            client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`, {
              timeouts: { busyMS: 50 },
            }),
          )
        ).timeout,
        50,
      );
      assert.equal(
        (
          await single(
            client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
          )
        ).timeout,
        2000,
      );
    } finally {
      await client.close();
    }
  });

  it('isolates concurrent direct-client overrides and ordinary queries', async () => {
    const client = sqlite3Client({
      fileName,
      serializer: JSONSerializer,
      timeouts: { busyMS: 2000 },
    });
    try {
      await client.connect();
      const results = await Promise.all([
        single(
          client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`, {
            timeouts: { busyMS: 20 },
          }),
        ),
        single(
          client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`, {
            timeouts: { busyMS: 50 },
          }),
        ),
        single(client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`)),
      ]);
      assert.deepEqual(
        results.map(({ timeout }) => timeout),
        [20, 50, 2000],
      );
      assert.equal(
        (
          await single(
            client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
          )
        ).timeout,
        2000,
      );
    } finally {
      await client.close();
    }
  });

  it('restores a failed direct operation before serving the next queued operation', async () => {
    const client = sqlite3Client({
      fileName,
      serializer: JSONSerializer,
      timeouts: { busyMS: 2000 },
    });
    try {
      await client.connect();
      const failed = assert.rejects(
        client.query(SQL`SELECT * FROM missing_table`, {
          timeouts: { busyMS: 20 },
        }),
      );
      const next = single(
        client.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`),
      );
      await failed;
      assert.equal((await next).timeout, 2000);
    } finally {
      await client.close();
    }
  });

  it('applies connection defaults to a provided client', async () => {
    const client = sqlite3Client({ fileName, serializer: JSONSerializer });
    const provided = sqlite3Pool({
      client,
      singleton: true,
      timeouts: { busyMS: 75 },
    });
    try {
      assert.equal(
        (
          await single(
            provided.execute.query<{ timeout: number }>(
              SQL`PRAGMA busy_timeout`,
            ),
          )
        ).timeout,
        75,
      );
    } finally {
      await provided.close();
      await client.close();
    }
  });

  it('restores the outer transaction timeout after a nested transaction override', async () => {
    await pool.withTransaction(
      async (transaction) => {
        await transaction.withTransaction(
          async (nested) => {
            assert.equal(
              (
                await single(
                  nested.execute.query<{ timeout: number }>(
                    SQL`PRAGMA busy_timeout`,
                  ),
                )
              ).timeout,
              20,
            );
          },
          { timeouts: { busyMS: 20 } },
        );
        assert.equal(
          (
            await single(
              transaction.execute.query<{ timeout: number }>(
                SQL`PRAGMA busy_timeout`,
              ),
            )
          ).timeout,
          100,
        );
      },
      {
        allowNestedTransactions: true,
        useSavepoints: true,
        timeouts: { busyMS: 100 },
      },
    );
  });

  it('can disable and then restore the connection busy timeout', async () => {
    const result = await single(
      pool.execute.query<{ timeout: number }>(SQL`PRAGMA busy_timeout`, {
        timeouts: { busyMS: 0 },
      }),
    );
    assert.equal(result.timeout, 0);
    assert.equal(await busyTimeout(), 2000);
  });
});
