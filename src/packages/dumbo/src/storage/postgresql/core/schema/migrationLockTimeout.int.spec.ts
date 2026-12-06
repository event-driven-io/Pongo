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
  LockNotAvailableError,
  QueryCanceledError,
  runSQLMigrations,
  schemaComponent,
  schemaComponentMigrator,
  single,
  SQL,
  sqlMigration,
} from '../../../../core';
import { pgPool, type PgNativePool } from '../../pg';

describe('PostgreSQL migration lock timeout', () => {
  let database: SharedPostgreSQLDatabase;
  let nativePool: pg.Pool;
  let pool: PgNativePool;
  let blocker: pg.Client;

  const timeouts = () =>
    single(
      pool.execute.query<{ lock_timeout: string; statement_timeout: string }>(
        SQL`SELECT current_setting('lock_timeout') AS lock_timeout,
                 current_setting('statement_timeout') AS statement_timeout`,
      ),
    );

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
    await pool.execute.command(
      SQL`DROP SCHEMA public CASCADE; CREATE SCHEMA public`,
    );
    await pool.execute.command(
      SQL`SET lock_timeout = '3s'; SET statement_timeout = '5s'`,
    );
    await runSQLMigrations(pool, [
      sqlMigration('initial', [
        SQL`CREATE TABLE messages (version TEXT); INSERT INTO messages VALUES ('1')`,
        SQL`CREATE TABLE timeout_observations (lock_timeout TEXT, statement_timeout TEXT)`,
      ]),
    ]);
    blocker = new pg.Client({ connectionString: database.connectionString });
    await blocker.connect();
    await blocker.query('BEGIN');
  });

  afterEach(async () => {
    await blocker.query('ROLLBACK');
    await blocker.end();
    await pool.close();
    await nativePool.end();
  });

  it.each(['configured', 'per call'] as const)(
    'fails a blocked rewrite with the %s lock timeout and permits a later retry',
    async (source) => {
      await blocker.query('SELECT * FROM messages');
      const migration = sqlMigration('version-to-int', [
        SQL`ALTER TABLE messages ALTER COLUMN version TYPE INT USING version::integer`,
      ]);
      const migrator = schemaComponentMigrator({
        pool,
        component: schemaComponent('messages', {
          migrations: () => [migration],
        }),
        lockTimeoutMS: source === 'configured' ? 100 : 3000,
        migrationTimeoutMS: 2000,
      });

      await assert.rejects(
        migrator.migrate(
          source === 'per call' ? { lockTimeoutMS: 100 } : undefined,
        ),
        LockNotAvailableError,
      );

      assert.deepEqual(await timeouts(), {
        lock_timeout: '3s',
        statement_timeout: '5s',
      });
      assert.deepEqual(
        (await pool.execute.query(SQL`SELECT version FROM messages`)).rows,
        [{ version: '1' }],
      );
      assert.deepEqual(
        (
          await pool.execute.query(
            SQL`SELECT name FROM dmb_migrations WHERE name = ${migration.name}`,
          )
        ).rows,
        [],
      );

      await blocker.query('ROLLBACK');
      const result = await migrator.migrate();

      assert.deepEqual(result.applied, [migration]);
      assert.deepEqual(
        (await pool.execute.query(SQL`SELECT version FROM messages`)).rows,
        [{ version: 1 }],
      );
      assert.deepEqual(await timeouts(), {
        lock_timeout: '3s',
        statement_timeout: '5s',
      });
    },
  );

  it('allows execution longer than the lock timeout and restores both settings after commit', async () => {
    await runSQLMigrations(
      pool,
      [
        sqlMigration('slow-statement', [
          SQL`SELECT pg_sleep(0.2)`,
          SQL`INSERT INTO timeout_observations SELECT current_setting('lock_timeout'), current_setting('statement_timeout')`,
        ]),
      ],
      { lockTimeoutMS: 50, migrationTimeoutMS: 2000 },
    );

    assert.deepEqual(
      (await pool.execute.query(SQL`SELECT * FROM timeout_observations`)).rows,
      [{ lock_timeout: '50ms', statement_timeout: '2s' }],
    );
    assert.deepEqual(await timeouts(), {
      lock_timeout: '3s',
      statement_timeout: '5s',
    });
  });

  it('still cancels execution that exceeds the statement timeout and restores both settings after rollback', async () => {
    await assert.rejects(
      runSQLMigrations(
        pool,
        [sqlMigration('too-slow', [SQL`SELECT pg_sleep(0.2)`])],
        {
          lockTimeoutMS: 100,
          migrationTimeoutMS: 50,
        },
      ),
      QueryCanceledError,
    );

    assert.deepEqual(await timeouts(), {
      lock_timeout: '3s',
      statement_timeout: '5s',
    });
  });

  it.each(['reading', 'recording'] as const)(
    'limits lock waits while %s migration history',
    async (operation) => {
      if (operation === 'reading')
        await blocker.query(
          'LOCK TABLE dmb_migrations IN ACCESS EXCLUSIVE MODE',
        );
      else
        await blocker.query(
          "INSERT INTO dmb_migrations (name, sql_hash) VALUES ('history', 'hash')",
        );

      await assert.rejects(
        runSQLMigrations(pool, [sqlMigration('history', [SQL`SELECT 1`])], {
          lockTimeoutMS: 100,
          migrationTimeoutMS: 2000,
        }),
        LockNotAvailableError,
      );

      assert.deepEqual(await timeouts(), {
        lock_timeout: '3s',
        statement_timeout: '5s',
      });
    },
  );

  it('restores both transaction-local timeouts before returning to a caller transaction', async () => {
    await pool.withTransaction(async ({ execute }) => {
      await execute.command(
        SQL`SET LOCAL lock_timeout = '7s'; SET LOCAL statement_timeout = '9s'`,
      );

      await runSQLMigrations(
        pool,
        [sqlMigration('caller-transaction', [SQL`SELECT 1`])],
        {
          execute,
          lockTimeoutMS: 100,
          migrationTimeoutMS: 2000,
        },
      );

      assert.deepEqual(
        await single(
          execute.query(SQL`SELECT current_setting('lock_timeout') AS lock_timeout,
          current_setting('statement_timeout') AS statement_timeout`),
        ),
        { lock_timeout: '7s', statement_timeout: '9s' },
      );
      return { success: true };
    });

    assert.deepEqual(await timeouts(), {
      lock_timeout: '3s',
      statement_timeout: '5s',
    });
  });

  it('can disable an inherited lock timeout for the migration and restores it afterwards', async () => {
    await runSQLMigrations(
      pool,
      [
        sqlMigration('no-lock-timeout', [
          SQL`INSERT INTO timeout_observations SELECT current_setting('lock_timeout'), current_setting('statement_timeout')`,
        ]),
      ],
      { lockTimeoutMS: 0 },
    );

    assert.deepEqual(
      (await pool.execute.query(SQL`SELECT * FROM timeout_observations`)).rows,
      [{ lock_timeout: '0', statement_timeout: '5s' }],
    );
    assert.deepEqual(await timeouts(), {
      lock_timeout: '3s',
      statement_timeout: '5s',
    });
  });
});
