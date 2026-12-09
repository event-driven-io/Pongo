import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'assert';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
} from 'vitest';
import { PostgreSQLConnectionString, tableExists } from '..';
import { dumbo, type Dumbo } from '../../../..';
import {
  combineMigrations,
  count,
  databaseComponent,
  databaseSchemaComponent,
  dumboSchema,
  indexComponent,
  jsonDocumentIndexTarget,
  jsonPathIndexTarget,
  migrationTableComponentFor,
  runSQLMigrations,
  extensionComponent,
  QueryCanceledError,
  single,
  SQL,
  sqlMigration,
  tableComponent,
  type AnyIndexComponent,
  type DatabaseLock,
  type SQLMigration,
} from '../../../../core';
import { pgDumboDriver, pgPool } from '../../pg';
import {
  acquireAdvisoryLock,
  AdvisoryLock,
  releaseAdvisoryLock,
} from '../locks';

const migrationsLockId = 123456789;

describe('Migration Integration Tests', () => {
  let pool: Dumbo;
  let database: SharedPostgreSQLDatabase;
  let connectionString: PostgreSQLConnectionString;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    connectionString = PostgreSQLConnectionString(database.connectionString);
    pool = dumbo({ connectionString, driver: pgDumboDriver });
  });

  afterAll(async () => {
    await pool.close();
    await database.close();
  });

  beforeEach(async () => {
    await pool.execute.query(
      SQL`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`,
    );
  });

  it('should apply multiple migrations sequentially', async () => {
    const firstMigration: SQLMigration = {
      name: 'initial_setup',
      sqls: [
        SQL`
                CREATE TABLE users (
                    id SERIAL PRIMARY KEY,
                    username VARCHAR(255) NOT NULL,
                    email VARCHAR(255) NOT NULL UNIQUE,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );`,
      ],
    };

    const secondMigration: SQLMigration = {
      name: 'add_roles_table',
      sqls: [
        SQL`
                CREATE TABLE roles (
                    id SERIAL PRIMARY KEY,
                    role_name VARCHAR(255) NOT NULL UNIQUE,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );`,
      ],
    };

    await runSQLMigrations(pool, [firstMigration, secondMigration], {
      lock: { options: { timeoutMS: 300 } },
    });

    const usersTableExists = await tableExists(pool.execute, 'users');
    const rolesTableExists = await tableExists(pool.execute, 'roles');

    assert.ok(usersTableExists, 'The users table should exist.');
    assert.ok(rolesTableExists, 'The roles table should exist.');
  });

  it('uses a schema-qualified custom migration table for all ledger operations', async () => {
    const migration = sqlMigration('custom-ledger:001', [
      SQL`CREATE TABLE custom_ledger_result (id TEXT PRIMARY KEY);`,
    ]);
    const options = {
      migrationTable: {
        schemaName: 'infra',
        tableName: 'app_migrations',
      },
    };

    const first = await runSQLMigrations(pool, [migration], options);
    const second = await runSQLMigrations(pool, [migration], options);
    const recorded = await count(
      pool.execute.query(
        SQL`SELECT COUNT(*) AS count FROM infra.app_migrations WHERE name = ${migration.name}`,
      ),
    );

    assert.deepStrictEqual(first.applied, [migration]);
    assert.deepStrictEqual(second.skipped, [migration]);
    assert.strictEqual(recorded, 1);
  });

  it('runs expanded database and schema feature component migrations in order', async () => {
    const schemaTableMigration = sqlMigration('schema-table:001', [
      SQL`CREATE TABLE component_users (id TEXT PRIMARY KEY);`,
    ]);
    const schemaFeatureMigration = sqlMigration('schema-feature:001', [
      SQL`CREATE TABLE schema_audit_log (id TEXT PRIMARY KEY);`,
    ]);
    const databaseFeatureMigration = sqlMigration('database-feature:001', [
      SQL`CREATE TABLE database_outbox (id TEXT PRIMARY KEY);`,
    ]);
    const audit = extensionComponent('audit', {
      migrations: () => [schemaFeatureMigration],
    });
    const eventStore = extensionComponent('eventStore', {
      migrations: () => [databaseFeatureMigration],
    });
    const users = tableComponent({
      tableName: 'users',
      migrations: () => [schemaTableMigration],
    });
    const component = databaseComponent({
      databaseName: 'app',
      schemas: {
        public: databaseSchemaComponent({
          schemaName: 'public',
          tables: { users },
          extensions: { audit },
        }),
      },
      extensions: { eventStore },
    });
    const options = { lock: { options: { timeoutMS: 300 } } };

    await runSQLMigrations(pool, component.migrations(), options);
    await runSQLMigrations(pool, component.migrations(), options);

    const migrationNames = await pool.execute.query<{ name: string }>(
      SQL`SELECT name FROM dmb_migrations WHERE name <> 'table:dmb_migrations:create' ORDER BY id`,
    );

    assert.deepStrictEqual(
      migrationNames.rows.map((row) => row.name),
      [
        'schema:public:create',
        'schema-table:001',
        'schema-feature:001',
        'database-feature:001',
      ],
    );
    assert.ok(await tableExists(pool.execute, 'component_users'));
    assert.ok(await tableExists(pool.execute, 'schema_audit_log'));
    assert.ok(await tableExists(pool.execute, 'database_outbox'));
  });

  it('rolls back migration SQL and ledger writes during dry run', async () => {
    const migration = sqlMigration('dry-run:001', [
      SQL`CREATE TABLE dry_run_result (id TEXT PRIMARY KEY);`,
    ]);

    const result = await runSQLMigrations(pool, [migration], {
      dryRun: 'transactional',
    });

    assert.deepStrictEqual(result.applied, [migration]);
    assert.deepStrictEqual(result.skipped, []);
    assert.strictEqual(
      await tableExists(pool.execute, 'dry_run_result'),
      false,
    );
    assert.strictEqual(
      await tableExists(pool.execute, 'dmb_migrations'),
      false,
    );
  });

  it('returns pending migrations without running them in a diff dry run', async () => {
    const migration = sqlMigration('dry-run:001', [
      SQL`CREATE TABLE dry_run_result (id TEXT PRIMARY KEY);`,
    ]);

    const result = await runSQLMigrations(pool, [migration], {
      dryRun: 'diff',
      lock: {
        databaseLock: {
          ...AdvisoryLock,
          withAcquire: () =>
            assert.fail('A diff preview acquired the migration lock'),
        },
      },
    });

    assert.deepStrictEqual(result.applied, [migration]);
    assert.deepStrictEqual(result.skipped, []);
    assert.strictEqual(
      await tableExists(pool.execute, 'dry_run_result'),
      false,
    );
    assert.strictEqual(
      await tableExists(pool.execute, 'dmb_migrations'),
      false,
    );
  });

  it('runs migrations from indexes declared on tables', async () => {
    const users = tableComponent({
      tableName: 'users',
      migrations: () => [
        sqlMigration('app:public:users:001:create-table', [
          SQL`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL);`,
        ]),
      ],
      indexes: {
        users_email_idx: indexComponent({
          indexName: 'users_email_idx',
          columnNames: ['email'],
          isUnique: true,
          migrations: () => [
            sqlMigration('app:public:users:users_email_idx:002:create-index', [
              SQL`CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON users (email);`,
            ]),
          ],
        }),
      },
    });
    const component = databaseComponent({
      databaseName: 'app',
      schemas: {
        public: databaseSchemaComponent({
          schemaName: 'public',
          tables: { users },
        }),
      },
    });
    await runSQLMigrations(pool, component.migrations(), {
      lock: { options: { timeoutMS: 300 } },
    });

    const indexExists = await pool.execute.query<{ exists: boolean }>(
      SQL`
        SELECT EXISTS (
          SELECT FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'users_email_idx'
        )`,
    );
    const migrationNames = await pool.execute.query<{ name: string }>(
      SQL`SELECT name FROM dmb_migrations WHERE name <> 'table:dmb_migrations:create' ORDER BY id`,
    );

    assert.strictEqual(indexExists.rows[0]?.exists, true);
    assert.deepStrictEqual(
      migrationNames.rows.map((row) => row.name),
      [
        'schema:public:create',
        'app:public:users:001:create-table',
        'app:public:users:users_email_idx:002:create-index',
      ],
    );
  });

  it('creates timestamp JSON path indexes that range queries use', async () => {
    const timestampIndex = (indexName: string, path: string) =>
      indexComponent({
        indexName,
        columnNames: ['data'],
        isUnique: false,
        target: jsonPathIndexTarget('data', [path], {
          type: SQL.column.type.Timestamptz,
        }),
      });
    const events = tableComponent({
      tableName: 'events',
      migrations: () => [
        sqlMigration('app:public:events:001:create-table', [
          SQL`CREATE TABLE events (id TEXT PRIMARY KEY, data JSONB NOT NULL);`,
        ]),
      ],
      indexes: {
        events_created_idx: timestampIndex('events_created_idx', 'created'),
        events_updated_idx: timestampIndex('events_updated_idx', 'updated'),
      },
    });

    await runSQLMigrations(pool, events.migrations());
    await runSQLMigrations(pool, events.migrations());

    const migrationNames = await pool.execute.query<{ name: string }>(
      SQL`SELECT name FROM dmb_migrations WHERE name <> 'table:dmb_migrations:create' ORDER BY id`,
    );
    assert.deepStrictEqual(
      migrationNames.rows.map((row) => row.name),
      [
        'app:public:events:001:create-table',
        'dmb:system:immutable_timestamps',
        'index:events:events_created_idx:create',
        'index:events:events_updated_idx:create',
      ],
    );

    const plan = await pool.withTransaction(async ({ execute }) => {
      await execute.command(SQL`SET LOCAL enable_seqscan = off`);
      return execute.query<{ 'QUERY PLAN': string }>(
        SQL`EXPLAIN SELECT id FROM events WHERE dmb_immutable_timestamptz(data #>> '{created}') > ${new Date('2026-01-01T00:00:00.000Z')}`,
      );
    });
    assert.match(
      plan.rows.map((row) => row['QUERY PLAN']).join('\n'),
      /events_created_idx/,
    );
  });

  describe('when an index is renamed', () => {
    const usersTable = (emailIndex: AnyIndexComponent) =>
      tableComponent({
        tableName: 'users',
        migrations: () => [
          sqlMigration('app:public:users:001:create-table', [
            SQL`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, data JSONB NOT NULL);`,
          ]),
        ],
        indexes: { [emailIndex.indexName]: emailIndex },
      });
    const emailIndex = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['email']),
    });
    const indexDefinitions = async () =>
      (
        await pool.execute.query<{ indexname: string }>(
          SQL`SELECT indexname FROM pg_indexes WHERE tablename = 'users' AND indexname <> 'users_pkey' ORDER BY indexname`,
        )
      ).rows;

    it('renames the index', async () => {
      await runSQLMigrations(pool, usersTable(emailIndex).migrations());

      await runSQLMigrations(
        pool,
        usersTable(emailIndex.rename('users_mail_idx')).migrations(),
      );

      assert.deepStrictEqual(
        (await indexDefinitions()).map(({ indexname }) => indexname),
        ['users_mail_idx'],
      );
    });
  });

  describe('when the SQL of an applied migration changes', () => {
    it('applies the migration again when it reapplies on hash mismatch', async () => {
      await runSQLMigrations(pool, [
        sqlMigration('app:counter', [
          SQL`CREATE TABLE IF NOT EXISTS counter (value INT); INSERT INTO counter VALUES (1);`,
        ]),
      ]);

      const result = await runSQLMigrations(pool, [
        sqlMigration(
          'app:counter',
          [
            SQL`CREATE TABLE IF NOT EXISTS counter (value INT); INSERT INTO counter VALUES (2);`,
          ],
          { ignoreHashMismatch: true, reapplyOnHashMismatch: true },
        ),
      ]);

      assert.deepStrictEqual(
        result.applied.map(({ name }) => name),
        ['app:counter'],
      );
      const values = await pool.execute.query<{ value: number }>(
        SQL`SELECT value FROM counter ORDER BY value`,
      );
      assert.deepStrictEqual(
        values.rows.map(({ value }) => value),
        [1, 2],
      );
    });

    it('applies a reapplied migration only once', async () => {
      const migration = sqlMigration(
        'app:counter',
        [
          SQL`CREATE TABLE IF NOT EXISTS counter (value INT); INSERT INTO counter VALUES (2);`,
        ],
        { ignoreHashMismatch: true, reapplyOnHashMismatch: true },
      );
      await runSQLMigrations(pool, [
        sqlMigration('app:counter', [
          SQL`CREATE TABLE IF NOT EXISTS counter (value INT); INSERT INTO counter VALUES (1);`,
        ]),
      ]);
      await runSQLMigrations(pool, [migration]);

      const result = await runSQLMigrations(pool, [migration]);

      assert.deepStrictEqual(result.applied, []);
      const values = await pool.execute.query<{ value: number }>(
        SQL`SELECT value FROM counter ORDER BY value`,
      );
      assert.deepStrictEqual(
        values.rows.map(({ value }) => value),
        [1, 2],
      );
    });
  });

  describe('when an index definition changes', () => {
    const usersTable = (emailIndex: AnyIndexComponent) =>
      tableComponent({
        tableName: 'users',
        migrations: () => [
          sqlMigration('app:public:users:001:create-table', [
            SQL`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, data JSONB NOT NULL);`,
          ]),
        ],
        indexes: { [emailIndex.indexName]: emailIndex },
      });
    const emailIndex = (
      options: Readonly<{ isUnique?: boolean; dropIfExists?: boolean }>,
    ) =>
      indexComponent({
        indexName: 'users_email_idx',
        columnNames: ['data'],
        isUnique: options.isUnique ?? false,
        dropIfExists: options.dropIfExists,
        target: jsonPathIndexTarget('data', ['email']),
      });
    const emailIndexDefinition = async () =>
      (
        await pool.execute.query<{ indexdef: string }>(
          SQL`SELECT indexdef FROM pg_indexes WHERE indexname = 'users_email_idx'`,
        )
      ).rows.map(({ indexdef }) => indexdef);

    it('drops the index and creates it again when it drops if exists', async () => {
      await runSQLMigrations(
        pool,
        usersTable(emailIndex({ dropIfExists: true })).migrations(),
      );

      await runSQLMigrations(
        pool,
        usersTable(
          emailIndex({ isUnique: true, dropIfExists: true }),
        ).migrations(),
      );

      const [definition] = await emailIndexDefinition();
      assert.match(definition!, /CREATE UNIQUE INDEX users_email_idx/);
    });

    it('keeps the index and rejects the change by default', async () => {
      await runSQLMigrations(pool, usersTable(emailIndex({})).migrations());

      await assert.rejects(
        runSQLMigrations(
          pool,
          usersTable(emailIndex({ isUnique: true })).migrations(),
        ),
        /Migration hash mismatch for "index:users:users_email_idx:create"/,
      );
      const [definition] = await emailIndexDefinition();
      assert.match(definition!, /CREATE INDEX users_email_idx/);
    });
  });

  it('should timeout if the advisory lock is not acquired within the specified time', async () => {
    const migration: SQLMigration = {
      name: 'timeout_migration',
      sqls: [
        SQL`CREATE TABLE timeout_table (
            id SERIAL PRIMARY KEY,
            data TEXT NOT NULL
        );`,
      ],
    };

    //Simulate holding the advisory lock
    const connection = await pool.connection();
    try {
      await acquireAdvisoryLock(connection.execute, {
        lockId: migrationsLockId,
        mode: 'Permanent',
      });

      try {
        await runSQLMigrations(pool, [migration], {
          lock: { options: { lockId: migrationsLockId, timeoutMS: 300 } },
        });

        assert.fail('The migration should have timed out and not proceeded.');
      } catch (error) {
        assert.ok(error instanceof Error);
        assert.strictEqual(
          error.message,
          'Failed to acquire advisory lock within the specified timeout. Migration aborted.',
          'throws a timeout error.',
        );
      }
    } finally {
      await releaseAdvisoryLock(connection.execute, {
        lockId: migrationsLockId,
      });
      await connection.close();
    }
  });

  it('holds the migration lock while applying a migration', async () => {
    const migration: SQLMigration = {
      name: 'concurrent_migration',
      sqls: [
        SQL`
                CREATE TABLE concurrent_table (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
      ],
    };

    const migrationApplying = Promise.withResolvers<void>();
    const canFinishMigration = Promise.withResolvers<void>();
    const pausingInsideLock: DatabaseLock = {
      ...AdvisoryLock,
      withAcquire: (execute, handle, options) =>
        AdvisoryLock.withAcquire(
          execute,
          async () => {
            migrationApplying.resolve();
            await canFinishMigration.promise;
            return handle();
          },
          options,
        ),
    };

    const migrating = runSQLMigrations(pool, [migration], {
      lock: {
        databaseLock: pausingInsideLock,
        options: { lockId: migrationsLockId },
      },
    });
    await migrationApplying.promise;

    let otherSessionAcquiredLock: boolean;
    try {
      otherSessionAcquiredLock = (
        await single(
          pool.execute.query<{ acquired: boolean }>(
            SQL`SELECT pg_try_advisory_xact_lock(${migrationsLockId}) AS acquired`,
          ),
        )
      ).acquired;
    } finally {
      canFinishMigration.resolve();
    }
    await migrating;

    assert.strictEqual(otherSessionAcquiredLock, false);
    assert.ok(await tableExists(pool.execute, 'concurrent_table'));
  });

  it.each(['own transaction', 'provided executor'] as const)(
    'skips a migration applied by a concurrent run with %s',
    async (execution) => {
      const migration = sqlMigration('duplicated_concurrent_migration', [
        SQL`CREATE TABLE duplicated_concurrent_table (id SERIAL PRIMARY KEY);`,
      ]);

      const checksDone = [
        Promise.withResolvers<void>(),
        Promise.withResolvers<void>(),
      ];
      const bothChecksDone = Promise.all(
        checksDone.map(({ promise }) => promise),
      );
      const lockAfterBothChecks = (
        checkDone: PromiseWithResolvers<void>,
      ): DatabaseLock => ({
        ...AdvisoryLock,
        withAcquire: async (execute, handle, options) => {
          checkDone.resolve();
          await bothChecksDone;
          return AdvisoryLock.withAcquire(execute, handle, options);
        },
      });

      const results = await Promise.all(
        checksDone.map((checkDone) => {
          const options = {
            lock: { databaseLock: lockAfterBothChecks(checkDone) },
          };
          return execution === 'provided executor'
            ? pool.withTransaction(async ({ execute }) => ({
                success: true,
                result: await runSQLMigrations(pool, [migration], {
                  ...options,
                  execute,
                }),
              }))
            : runSQLMigrations(pool, [migration], options);
        }),
      );

      assert.deepStrictEqual(
        results.filter(({ applied }) => applied.length > 0),
        [{ applied: [migration], skipped: [] }],
      );
      assert.deepStrictEqual(
        results.filter(({ skipped }) => skipped.length > 0),
        [{ applied: [], skipped: [migration] }],
      );
      assert.strictEqual(
        await count(
          pool.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*)::int AS count FROM dmb_migrations WHERE name = ${migration.name}`,
          ),
        ),
        1,
      );
      assert.ok(await tableExists(pool.execute, 'duplicated_concurrent_table'));
    },
  );

  it('applies the remaining migrations after another run applied part of the batch', async () => {
    const first = sqlMigration('concurrent:001', [
      SQL`CREATE TABLE concurrent_result (id INTEGER PRIMARY KEY);`,
    ]);
    const second = sqlMigration('concurrent:002', [
      SQL`INSERT INTO concurrent_result (id) VALUES (1);`,
    ]);
    const migrationTable = { schemaName: 'ops', tableName: 'app_migrations' };
    const lockAfterFirstMigration: DatabaseLock = {
      ...AdvisoryLock,
      withAcquire: async (execute, handle, options) => {
        await runSQLMigrations(pool, [first], { migrationTable });
        return AdvisoryLock.withAcquire(execute, handle, options);
      },
    };

    const result = await runSQLMigrations(pool, [first, second], {
      migrationTable,
      lock: { databaseLock: lockAfterFirstMigration },
    });

    assert.deepStrictEqual(result, { applied: [second], skipped: [first] });
    assert.deepStrictEqual(
      (await pool.execute.query(SQL`SELECT id FROM concurrent_result`)).rows,
      [{ id: 1 }],
    );
  });

  it('rejects a migration hash recorded by another run before acquiring the lock', async () => {
    const migration = sqlMigration('concurrent:hash', [
      SQL`CREATE TABLE concurrent_hash (id INTEGER PRIMARY KEY);`,
    ]);
    const changed = sqlMigration(migration.name, [
      SQL`CREATE TABLE concurrent_hash (id TEXT PRIMARY KEY);`,
    ]);
    const lockAfterChangedMigration: DatabaseLock = {
      ...AdvisoryLock,
      withAcquire: async (execute, handle, options) => {
        await runSQLMigrations(pool, [changed]);
        return AdvisoryLock.withAcquire(execute, handle, options);
      },
    };

    await assert.rejects(
      runSQLMigrations(pool, [migration], {
        lock: { databaseLock: lockAfterChangedMigration },
      }),
      {
        message: `Migration hash mismatch for "${migration.name}". Aborting migration.`,
      },
    );
    assert.deepStrictEqual(await runSQLMigrations(pool, [changed]), {
      applied: [],
      skipped: [changed],
    });
  });

  it('skips recorded migrations without acquiring the migration lock', async () => {
    const migration = sqlMigration('concurrent:already-applied', [
      SQL`CREATE TABLE already_applied (id INTEGER PRIMARY KEY);`,
    ]);
    await runSQLMigrations(pool, [migration]);

    const result = await runSQLMigrations(pool, [migration], {
      lock: {
        databaseLock: {
          ...AdvisoryLock,
          withAcquire: () =>
            assert.fail('Already applied migrations acquired the lock'),
        },
      },
    });

    assert.deepStrictEqual(result, { applied: [], skipped: [migration] });
  });

  it('rejects a changed recorded hash before applying the remaining migrations', async () => {
    const recorded = sqlMigration('concurrent:recorded', [
      SQL`CREATE TABLE recorded_result (id INTEGER PRIMARY KEY);`,
    ]);
    const changed = sqlMigration(recorded.name, [
      SQL`CREATE TABLE recorded_result (id TEXT PRIMARY KEY);`,
    ]);
    const remaining = sqlMigration('concurrent:remaining', [
      SQL`CREATE TABLE remaining_result (id INTEGER PRIMARY KEY);`,
    ]);
    await runSQLMigrations(pool, [recorded]);

    const lockAfterHashOverride: DatabaseLock = {
      ...AdvisoryLock,
      withAcquire: async (execute, handle, options) => {
        await runSQLMigrations(pool, [changed], {
          overrideMigrationHashes: true,
        });
        return AdvisoryLock.withAcquire(execute, handle, options);
      },
    };

    await assert.rejects(
      runSQLMigrations(pool, [recorded, remaining], {
        lock: { databaseLock: lockAfterHashOverride },
      }),
      {
        message: `Migration hash mismatch for "${recorded.name}". Aborting migration.`,
      },
    );
    assert.strictEqual(
      await tableExists(pool.execute, 'remaining_result'),
      false,
    );
  });

  it('should correctly apply a migration if the hash matches the previous migration with the same name', async () => {
    const migration: SQLMigration = {
      name: 'hash_check_migration',
      sqls: [
        SQL`
                CREATE TABLE hash_table (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
      ],
    };

    await runSQLMigrations(pool, [migration]);

    // Attempt to run the same migration again with the same content
    await runSQLMigrations(pool, [migration]); // This should succeed without error

    const migrationCount = await count(
      pool.execute.query<{ count: number }>(
        SQL`SELECT COUNT(*)::int as count FROM dmb_migrations WHERE name = 'hash_check_migration'`,
      ),
    );
    assert.strictEqual(
      migrationCount,
      1,
      'The migration should only be applied once.',
    );
  });

  it('should fail if a migration with the same name has a different hash', async () => {
    const migration: SQLMigration = {
      name: 'hash_check_migration',
      sqls: [
        SQL`
                CREATE TABLE hash_table (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
      ],
    };

    await runSQLMigrations(pool, [migration]);

    const modifiedMigration: SQLMigration = {
      ...migration,
      sqls: [
        SQL`
                CREATE TABLE hash_table (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL,
                    extra_column INT
                );`,
      ],
    };

    try {
      await runSQLMigrations(pool, [modifiedMigration]);
      assert.fail('The migration should have failed due to a hash mismatch.');
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.strictEqual(
        error.message,
        `Migration hash mismatch for "hash_check_migration". Aborting migration.`,
        'throws a hash mismatch error.',
      );
    }
  });

  it('skips an already applied migration and keeps its recorded hash when its SQL changes and the migrator ignores hash mismatches', async () => {
    const migration: SQLMigration = {
      name: 'hash_check_migration',
      sqls: [
        SQL`
                CREATE TABLE hash_table (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
      ],
    };

    await runSQLMigrations(pool, [migration]);

    const { sql_hash: initialHash } = await single(
      pool.execute.query<{ sql_hash: string }>(
        SQL`
          SELECT sql_hash FROM dmb_migrations WHERE name = 'hash_check_migration'`,
      ),
    );

    const modifiedMigration: SQLMigration = {
      ...migration,
      sqls: [
        SQL`
                CREATE TABLE hash_table (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL,
                    extra_column INT
                );`,
      ],
    };

    const result = await runSQLMigrations(pool, [modifiedMigration], {
      ignoreMigrationHashMismatch: true,
    });

    assert.ok(
      result.skipped.some((m) => m.name === 'hash_check_migration'),
      'The modified migration should be skipped due to hash mismatch.',
    );

    const { sql_hash: recordedHash } = await single(
      pool.execute.query<{ sql_hash: string }>(
        SQL`SELECT sql_hash FROM dmb_migrations WHERE name = 'hash_check_migration'`,
      ),
    );
    assert.strictEqual(recordedHash, initialHash);
  });

  it('skips an already applied migration with ignored hash mismatch when its SQL changes', async () => {
    const migration = sqlMigration(
      'ignored_hash_check_migration',
      [
        SQL`
          CREATE TABLE ignored_hash_table (
            id SERIAL PRIMARY KEY,
            data TEXT NOT NULL
          );`,
      ],
      { ignoreHashMismatch: true },
    );

    await runSQLMigrations(pool, [migration]);

    const { sql_hash: initialHash } = await single(
      pool.execute.query<{ sql_hash: string }>(
        SQL`SELECT sql_hash FROM dmb_migrations WHERE name = 'ignored_hash_check_migration'`,
      ),
    );

    const modifiedMigration = sqlMigration(
      migration.name,
      [
        SQL`
          CREATE TABLE ignored_hash_table (
            id SERIAL PRIMARY KEY,
            data TEXT NOT NULL,
            extra_column INT
          );`,
      ],
      { ignoreHashMismatch: true },
    );

    const result = await runSQLMigrations(pool, [modifiedMigration]);

    assert.deepStrictEqual(result.skipped, [modifiedMigration]);

    const { sql_hash: recordedHash } = await single(
      pool.execute.query<{ sql_hash: string }>(
        SQL`SELECT sql_hash FROM dmb_migrations WHERE name = 'ignored_hash_check_migration'`,
      ),
    );
    assert.strictEqual(recordedHash, initialHash);
  });

  it('handles a large migration with multiple SQL statements', async () => {
    const migration: SQLMigration = {
      name: 'large_migration',
      sqls: [
        SQL`
                CREATE TABLE large_table_1 (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
        SQL`
                CREATE TABLE large_table_2 (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
        SQL`
                CREATE TABLE large_table_3 (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
        SQL`
                CREATE TABLE large_table_4 (
                    id SERIAL PRIMARY KEY,
                    data TEXT NOT NULL
                );`,
      ],
    };

    await runSQLMigrations(pool, [migration]);

    const table1Exists = await tableExists(pool.execute, 'large_table_1');
    const table2Exists = await tableExists(pool.execute, 'large_table_2');
    const table3Exists = await tableExists(pool.execute, 'large_table_3');
    const table4Exists = await tableExists(pool.execute, 'large_table_4');

    assert.ok(table1Exists, 'The large_table_1 table should exist.');
    assert.ok(table2Exists, 'The large_table_2 table should exist.');
    assert.ok(table3Exists, 'The large_table_3 table should exist.');
    assert.ok(table4Exists, 'The large_table_4 table should exist.');
  });

  describe('on a single pooled connection', () => {
    let nativePool: pg.Pool;
    let singleConnectionPool: Dumbo;

    const showStatementTimeout = async () =>
      (
        await single(
          singleConnectionPool.execute.query<{ statement_timeout: string }>(
            SQL`SHOW statement_timeout`,
          ),
        )
      ).statement_timeout;

    beforeEach(async () => {
      nativePool = new pg.Pool({ connectionString, max: 1 });
      singleConnectionPool = pgPool({ connectionString, pool: nativePool });
      await singleConnectionPool.execute.command(
        SQL`SET statement_timeout = '5s'`,
      );
    });

    afterEach(async () => {
      await singleConnectionPool.close();
      await nativePool.end();
    });

    it('keeps the connection statement timeout after migrations run', async () => {
      await runSQLMigrations(singleConnectionPool, [
        sqlMigration('statement-timeout:001', [
          SQL`CREATE TABLE statement_timeout_result (id TEXT PRIMARY KEY);`,
        ]),
      ]);

      assert.strictEqual(await showStatementTimeout(), '5s');
    });

    it('does not limit migration statements with the lock timeout', async () => {
      await runSQLMigrations(
        singleConnectionPool,
        [sqlMigration('statement-timeout:002', [SQL`SELECT pg_sleep(0.5);`])],
        { lock: { options: { timeoutMS: 300 } } },
      );

      assert.strictEqual(await showStatementTimeout(), '5s');
    });
  });

  describe('with migrationTimeoutMS', () => {
    let blocker: pg.Client;

    beforeEach(async () => {
      await pool.execute.batchCommand(
        combineMigrations(...migrationTableComponentFor().migrations()),
      );
      blocker = new pg.Client({ connectionString });
      await blocker.connect();
      await blocker.query('BEGIN');
    });

    afterEach(async () => {
      await blocker.query('ROLLBACK');
      await blocker.end();
    });

    it('cancels checking whether a migration was applied when it exceeds migrationTimeoutMS', async () => {
      await blocker.query('LOCK TABLE dmb_migrations IN ACCESS EXCLUSIVE MODE');

      await assert.rejects(
        () =>
          runSQLMigrations(
            pool,
            [sqlMigration('timeout:check', [SQL`SELECT 1;`])],
            { migrationTimeoutMS: 100 },
          ),
        QueryCanceledError,
      );
    });

    it('cancels recording an applied migration when it exceeds migrationTimeoutMS', async () => {
      await blocker.query(
        `INSERT INTO dmb_migrations (name, sql_hash) VALUES ('timeout:record', 'hash')`,
      );

      await assert.rejects(
        () =>
          runSQLMigrations(
            pool,
            [sqlMigration('timeout:record', [SQL`SELECT 1;`])],
            { migrationTimeoutMS: 100 },
          ),
        QueryCanceledError,
      );
    });
  });

  describe('running schema component SQL', () => {
    const usersEmail = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: true,
    });
    const usersDocument = indexComponent({
      indexName: 'users_document_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonDocumentIndexTarget('data'),
    });
    const usersUniqueDocument = indexComponent({
      indexName: 'users_document_uq',
      columnNames: ['data'],
      isUnique: true,
      target: jsonDocumentIndexTarget('data'),
    });

    const usersTable = (
      indexes: Record<string, ReturnType<typeof indexComponent>> = {
        email: usersEmail,
      },
    ) =>
      tableComponent({
        tableName: 'users',
        columns: {
          _id: dumboSchema.column('_id', SQL.column.type.Text, {
            primaryKey: true,
            notNull: true,
          }),
          email: dumboSchema.column('email', SQL.column.type.Text, {
            notNull: true,
          }),
          data: dumboSchema.column('data', SQL.column.type.JSONB()),
        },
        indexes,
      });

    const usersIn = (
      schemaName: string,
      indexes?: Record<string, ReturnType<typeof indexComponent>>,
    ) =>
      databaseSchemaComponent({
        schemaName,
        tables: { users: usersTable(indexes) },
      });

    const migrate = (options: Parameters<typeof databaseComponent>[0]) =>
      runSQLMigrations(
        pool,
        databaseComponent({ databaseName: 'app', ...options }).migrations(),
      );

    const indexAccessMethod = async (indexName: string): Promise<string> =>
      single(
        pool.execute.query<{ amname: string }>(
          SQL`
            SELECT am.amname
            FROM pg_class c
              JOIN pg_am am ON am.oid = c.relam
            WHERE c.relname = ${indexName}`,
        ),
      ).then((row) => row.amname);

    const tableExistsIn = async (
      databaseSchemaName: string,
      tableName: string,
    ): Promise<boolean> =>
      single(
        pool.execute.query<{ exists: boolean }>(
          SQL`
            SELECT EXISTS (
              SELECT FROM information_schema.tables
              WHERE table_schema = ${databaseSchemaName}
                AND table_name = ${tableName}
            )`,
        ),
      ).then((row) => row.exists);

    beforeEach(() =>
      pool.execute.command(SQL`DROP SCHEMA IF EXISTS crm CASCADE`),
    );

    it('creates a table for the default schema in the search path', async () => {
      await migrate({ tables: { users: usersTable() } });

      assert.ok(await tableExistsIn('public', 'users'));
    });

    it('indexes a JSON document with GIN, and with btree when it is unique', async () => {
      await migrate({
        tables: {
          users: usersTable({
            document: usersDocument,
            uniqueDocument: usersUniqueDocument,
          }),
        },
      });

      assert.strictEqual(await indexAccessMethod('users_document_idx'), 'gin');
      assert.strictEqual(await indexAccessMethod('users_document_uq'), 'btree');
    });

    it('creates JSON path indexes on JSON values that queries reading the same field use', async () => {
      const jsonValueIndex = (indexName: string, path: readonly string[]) =>
        indexComponent({
          indexName,
          columnNames: ['data'],
          isUnique: false,
          target: jsonPathIndexTarget('data', path, {
            type: SQL.column.type.JSONB(),
          }),
        });
      await migrate({
        tables: {
          users: usersTable({
            age: jsonValueIndex('users_age_idx', ['age']),
            score: jsonValueIndex('users_score_idx', ['profile', 'score']),
          }),
        },
      });

      const planOf = (query: SQL) =>
        pool.withTransaction(async ({ execute }) => {
          await execute.command(SQL`SET LOCAL enable_seqscan = off`);
          const plan = await execute.query<{ 'QUERY PLAN': string }>(
            SQL`EXPLAIN ${query}`,
          );
          return plan.rows.map((row) => row['QUERY PLAN']).join('\n');
        });

      assert.match(
        await planOf(
          SQL`SELECT _id FROM users WHERE data -> 'age' = '5'::jsonb`,
        ),
        /users_age_idx/,
      );
      assert.match(
        await planOf(
          SQL`SELECT _id FROM users WHERE data #> '{profile,score}' > '5'::jsonb`,
        ),
        /users_score_idx/,
      );
    });

    describe('names PostgreSQL would cut to 63 bytes', () => {
      const tooLongName = 'n'.repeat(64);

      it('refuses a table name and creates no table', async () => {
        await assert.rejects(
          migrate({
            tables: {
              users: tableComponent({
                tableName: tooLongName,
                columns: {
                  _id: dumboSchema.column('_id', SQL.column.type.Text, {
                    primaryKey: true,
                  }),
                },
              }),
            },
          }),
          new RegExp(`"${tooLongName}" is 64 bytes long`),
        );

        assert.ok(!(await tableExistsIn('public', tooLongName.slice(0, 63))));
      });

      it('refuses a schema name and creates no schema', async () => {
        await assert.rejects(
          migrate({ schemas: { crm: usersIn(tooLongName) } }),
          new RegExp(`"${tooLongName}" is 64 bytes long`),
        );

        const schemas = await pool.execute.query(
          SQL`SELECT 1 FROM information_schema.schemata WHERE schema_name = ${tooLongName.slice(0, 63)}`,
        );
        assert.strictEqual(schemas.rows.length, 0);
      });

      it('refuses an index name and creates no index', async () => {
        await assert.rejects(
          migrate({
            tables: {
              users: usersTable({
                email: indexComponent({
                  indexName: tooLongName,
                  columnNames: ['email'],
                  isUnique: false,
                }),
              }),
            },
          }),
          new RegExp(`"${tooLongName}" is 64 bytes long`),
        );

        const indexes = await pool.execute.query(
          SQL`SELECT 1 FROM pg_indexes WHERE indexname = ${tooLongName.slice(0, 63)}`,
        );
        assert.strictEqual(indexes.rows.length, 0);
      });
    });

    it('creates a named schema and qualifies its table with it', async () => {
      await migrate({ schemas: { crm: usersIn('crm') } });

      assert.ok(await tableExistsIn('crm', 'users'));
      assert.ok(!(await tableExistsIn('public', 'users')));
    });

    it('keeps the default schema and a named one on separate tables', async () => {
      await runSQLMigrations(
        pool,
        databaseComponent({
          databaseName: 'app',
          tables: { users: usersTable() },
        })
          .withSchema({ crm: usersIn('crm') })
          .migrations(),
      );
      await pool.execute.command(
        SQL`INSERT INTO users (_id, email) VALUES ('1', 'default@test')`,
      );

      assert.strictEqual(
        await count(
          pool.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*)::int as count FROM public.users`,
          ),
        ),
        1,
      );
      assert.strictEqual(
        await count(
          pool.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*)::int as count FROM crm.users`,
          ),
        ),
        0,
      );
    });
  });
});
