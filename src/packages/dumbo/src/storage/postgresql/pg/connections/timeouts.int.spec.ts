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
  it,
} from 'vitest';
import {
  transactionFactoryWithDbClient,
  JSONSerializer,
  LockNotAvailableError,
  schemaComponent,
  single,
  SQL,
  sqlMigration,
} from '../../../../core';
import {
  endPgPool,
  getPgPool,
  pgPool,
  pgTransaction,
  type PgConnection,
} from '.';
import { schemaComponentMigrator } from '../../../../core';

describe('PostgreSQL driver timeout options', () => {
  let database: SharedPostgreSQLDatabase;
  let pool: ReturnType<typeof pgPool>;

  const settingsSQL = SQL`SELECT current_setting('statement_timeout') AS statement_timeout,
    current_setting('lock_timeout') AS lock_timeout`;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    pool = pgPool({
      connectionString: database.connectionString,
      timeouts: { statementMS: 4000, lockMS: 2000 },
    });
    await pool.execute.command(
      SQL`DROP SCHEMA public CASCADE; CREATE SCHEMA public`,
    );
  });

  afterEach(async () => {
    await pool.close();
  });

  it('preserves the native pool release event after a successful query', async () => {
    const native = getPgPool(database.connectionString);
    const releases: unknown[] = [];
    const onRelease = (error: unknown) => releases.push(error);
    native.on('release', onRelease);
    try {
      await pool.execute.query(SQL`SELECT 1`);
      assert.deepEqual(releases, [undefined]);
    } finally {
      native.off('release', onRelease);
      await endPgPool({ connectionString: database.connectionString });
    }
  });

  it('applies connection defaults and restores them after a query override', async () => {
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
    assert.deepEqual(
      await single(
        pool.execute.query(settingsSQL, {
          timeouts: { statementMS: 1000, lockMS: 50 },
        }),
      ),
      { statement_timeout: '1s', lock_timeout: '50ms' },
    );
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it('preserves connection and transaction scopes around a nested query override', async () => {
    await pool.withConnection(
      async (connection) => {
        assert.deepEqual(await single(connection.execute.query(settingsSQL)), {
          statement_timeout: '4s',
          lock_timeout: '500ms',
        });
        await connection.withTransaction(
          async (transaction) => {
            assert.deepEqual(
              await single(transaction.execute.query(settingsSQL)),
              { statement_timeout: '3s', lock_timeout: '500ms' },
            );
            assert.deepEqual(
              await single(
                transaction.execute.query(settingsSQL, {
                  timeouts: { lockMS: 20 },
                }),
              ),
              { statement_timeout: '3s', lock_timeout: '20ms' },
            );
          },
          { timeouts: { statementMS: 3000 } },
        );
        assert.deepEqual(await single(connection.execute.query(settingsSQL)), {
          statement_timeout: '4s',
          lock_timeout: '500ms',
        });
      },
      { timeouts: { lockMS: 500 } },
    );
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it('applies scope timeouts to a pool created from an existing connection', async () => {
    await pool.withConnection(async (connection) => {
      const ambient = pgPool({ connection });
      await ambient.withConnection(
        async (scoped) => {
          assert.deepEqual(await single(scoped.execute.query(settingsSQL)), {
            statement_timeout: '4s',
            lock_timeout: '50ms',
          });
        },
        { timeouts: { lockMS: 50 } },
      );
      assert.deepEqual(await single(connection.execute.query(settingsSQL)), {
        statement_timeout: '4s',
        lock_timeout: '2s',
      });
    });
  });

  it('keeps the outer transaction for a scope with timeouts on an existing connection', async () => {
    await assert.rejects(
      pool.withTransaction(
        async (transaction) => {
          await transaction.execute.command(SQL`CREATE TABLE scoped (id INT)`);
          await pgPool({ connection: transaction.connection }).withConnection(
            (scoped) =>
              scoped.withTransaction((nested) =>
                nested.execute.command(SQL`INSERT INTO scoped VALUES (1)`),
              ),
            { timeouts: { lockMS: 50 } },
          );
          throw new Error('rollback');
        },
        { allowNestedTransactions: true },
      ),
      /rollback/,
    );
    assert.deepEqual(
      await single(
        pool.execute.query(SQL`SELECT to_regclass('scoped') AS scoped`),
      ),
      { scoped: null },
    );
  });

  it('merges a migration override per field and restores connection defaults', async () => {
    const component = schemaComponent('observations', {
      migrations: () => [
        sqlMigration('observe', [
          SQL`CREATE TABLE observations AS SELECT current_setting('statement_timeout') AS statement_timeout,
        current_setting('lock_timeout') AS lock_timeout`,
        ]),
      ],
    });
    await schemaComponentMigrator({
      pool,
      component,
      timeouts: { statementMS: 3000, lockMS: 500 },
    }).migrate({ timeouts: { statementMS: undefined, lockMS: 50 } });

    assert.deepEqual(
      await single(pool.execute.query(SQL`SELECT * FROM observations`)),
      { statement_timeout: '3s', lock_timeout: '50ms' },
    );
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it('cancels a blocked migration with the migration lock timeout and permits a retry', async () => {
    await pool.execute.command(
      SQL`CREATE TABLE messages (version TEXT); INSERT INTO messages VALUES ('1')`,
    );
    const blocker = new pg.Client({
      connectionString: database.connectionString,
    });
    await blocker.connect();
    const migrator = schemaComponentMigrator({
      pool,
      component: schemaComponent('messages', {
        migrations: () => [
          sqlMigration('convert', [
            SQL`ALTER TABLE messages ALTER COLUMN version TYPE INT USING version::integer`,
          ]),
        ],
      }),
      timeouts: { statementMS: 2000, lockMS: 500 },
    });
    try {
      await blocker.query('BEGIN; SELECT * FROM messages');
      await assert.rejects(
        migrator.migrate({ timeouts: { lockMS: 50 } }),
        LockNotAvailableError,
      );
      assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
        statement_timeout: '4s',
        lock_timeout: '2s',
      });
      await blocker.query('ROLLBACK');
      await migrator.migrate();
      assert.deepEqual(
        await single(pool.execute.query(SQL`SELECT version FROM messages`)),
        { version: 1 },
      );
    } finally {
      await blocker.query('ROLLBACK');
      await blocker.end();
    }
  });

  it('merges transaction defaults per field and lets grouped timeouts override legacy options', async () => {
    const configured = pgPool({
      connectionString: database.connectionString,
      transactionOptions: { timeouts: { statementMS: 3000, lockMS: 500 } },
    });
    try {
      await configured.withTransaction(
        async (transaction) => {
          assert.deepEqual(
            await single(transaction.execute.query(settingsSQL)),
            {
              statement_timeout: '3s',
              lock_timeout: '50ms',
            },
          );
        },
        {
          statementTimeoutMS: 25,
          timeouts: { statementMS: undefined, lockMS: 50 },
        },
      );
    } finally {
      await configured.close();
    }
  });

  it('applies the transaction lock timeout until the transaction ends', async () => {
    await pool.withTransaction(
      async (transaction) => {
        assert.deepEqual(await single(transaction.execute.query(settingsSQL)), {
          statement_timeout: '4s',
          lock_timeout: '75ms',
        });
      },
      { lockTimeoutMS: 75 },
    );
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it('applies both timeouts to a batch and restores them after the batch', async () => {
    const results = await pool.execute.batchQuery([settingsSQL, settingsSQL], {
      timeouts: { statementMS: 0, lockMS: 50 },
    });
    for (const result of results)
      assert.deepEqual(result.rows[0], {
        statement_timeout: '0',
        lock_timeout: '50ms',
      });
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it.each(['transaction', 'connection'] as const)(
    'restores the outer timeout after a nested override through the %s',
    async (source) => {
      await pool.withTransaction(
        async (transaction) => {
          const factory =
            source === 'transaction' ? transaction : transaction.connection;
          await factory.withTransaction(
            async (nested) => {
              assert.equal(
                (
                  await single(
                    nested.execute.query<{ lock_timeout: string }>(settingsSQL),
                  )
                ).lock_timeout,
                '20ms',
              );
            },
            { timeouts: { lockMS: 20 } },
          );
          assert.equal(
            (
              await single(
                transaction.execute.query<{ lock_timeout: string }>(
                  settingsSQL,
                ),
              )
            ).lock_timeout,
            '100ms',
          );
        },
        {
          allowNestedTransactions: true,
          useSavepoints: true,
          timeouts: { lockMS: 100 },
        },
      );
    },
  );

  it('keeps defaults separate for logical pools sharing a native pool', async () => {
    const statementPool = pgPool({
      connectionString: database.connectionString,
      timeouts: { statementMS: 1000 },
    });
    const lockPool = pgPool({
      connectionString: database.connectionString,
      timeouts: { lockMS: 50 },
    });
    try {
      assert.deepEqual(await single(statementPool.execute.query(settingsSQL)), {
        statement_timeout: '1s',
        lock_timeout: '0',
      });
      assert.deepEqual(await single(lockPool.execute.query(settingsSQL)), {
        statement_timeout: '0',
        lock_timeout: '50ms',
      });
    } finally {
      await statementPool.close();
      await lockPool.close();
    }
  });

  it('keeps one leased client for a transaction created from a native pool', async () => {
    const native = new pg.Pool({
      connectionString: database.connectionString,
      max: 2,
    });
    const connection = await pool.connection();
    const transaction = transactionFactoryWithDbClient<PgConnection>({
      connection: () => ({
        ...connection,
        open: () => Promise.resolve(native as unknown as pg.PoolClient),
      }),
      initTransaction: pgTransaction(JSONSerializer),
    }).transaction();
    const backendPid = () =>
      single(
        transaction.execute.query<{ pid: number }>(
          SQL`SELECT pg_backend_pid() AS pid`,
        ),
      );
    try {
      await transaction.begin();
      const [first, second] = await Promise.all([backendPid(), backendPid()]);
      assert.equal(first.pid, second.pid);
      await transaction.commit();
      assert.equal(native.idleCount, native.totalCount);
    } finally {
      await connection.close();
      await native.end();
    }
  });

  it('applies the timeouts of a connection until it is closed', async () => {
    const connection = await pool.connection({ timeouts: { lockMS: 75 } });
    assert.deepEqual(await single(connection.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '75ms',
    });
    await connection.close();
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it('applies the timeouts of a connection from a pool on an existing connection until it is closed', () =>
    pool.withConnection(async (existing) => {
      const connection = await pgPool({ connection: existing }).connection({
        timeouts: { lockMS: 75 },
      });
      assert.deepEqual(await single(connection.execute.query(settingsSQL)), {
        statement_timeout: '4s',
        lock_timeout: '75ms',
      });
      await connection.close();
      assert.deepEqual(await single(existing.execute.query(settingsSQL)), {
        statement_timeout: '4s',
        lock_timeout: '2s',
      });
    }));

  it('releases a connection once when it is closed twice', async () => {
    const connection = await pool.connection();
    await connection.execute.query(SQL`SELECT 1`);
    await connection.close();
    await connection.close();
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });

  it('restores both defaults after a query fails', async () => {
    await assert.rejects(
      pool.execute.query(SQL`SELECT 1 / 0`, {
        timeouts: { statementMS: 1000, lockMS: 50 },
      }),
    );
    assert.deepEqual(await single(pool.execute.query(settingsSQL)), {
      statement_timeout: '4s',
      lock_timeout: '2s',
    });
  });
});
