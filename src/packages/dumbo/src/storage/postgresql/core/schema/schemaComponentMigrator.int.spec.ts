import assert from 'node:assert/strict';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  dumboSchema,
  schemaComponentMigrator,
  dumbo,
  InvalidOperationError,
  PendingMigrationsError,
  schemaComponent,
  SQL,
  sqlMigration,
  type Dumbo,
} from '../../../..';
import { PostgreSQLConnectionString } from '..';
import { pgDumboDriver } from '../../pg';
import { tableExists } from './schema';

const users = schemaComponent('users', {
  migrations: () => [
    sqlMigration('users:create', [SQL`CREATE TABLE users (id INTEGER)`]),
  ],
});

const usersWithChangedSQL = schemaComponent('users', {
  migrations: () => [
    sqlMigration('users:create', [SQL`CREATE TABLE users (id TEXT)`]),
  ],
});

const position = dumboSchema.sequence('position', {
  startWith: 100,
  incrementBy: 10,
});

const tableWithPosition = <const Name extends string>(name: Name) =>
  dumboSchema.table(name, {
    sequences: { position },
    columns: {
      position: dumboSchema.column('position', SQL.column.type.BigInteger, {
        default: position.nextValue,
      }),
    },
  });

describe('PostgreSQL schema component migrator', () => {
  let container: StartedPostgreSqlContainer;
  let pool: Dumbo;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18.0').start();
    pool = dumbo({
      connectionString: PostgreSQLConnectionString(
        container.getConnectionUri(),
      ),
      driver: pgDumboDriver,
    });
  });

  afterAll(async () => {
    await pool?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    await pool.execute.command(
      SQL`DROP SCHEMA IF EXISTS ops CASCADE; DROP SCHEMA IF EXISTS crm CASCADE; DROP SCHEMA IF EXISTS alternate CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;`,
    );
  });

  it('reports pending migrations without creating migration history', async () => {
    const migrator = schemaComponentMigrator({ pool, component: users });

    await assert.rejects(migrator.ensureMigrated(), (error) => {
      assert.ok(error instanceof PendingMigrationsError);
      assert.deepEqual(
        error.pendingMigrations.map(({ name }) => name),
        ['users:create'],
      );
      return true;
    });

    assert.equal(await tableExists(pool.execute, 'dmb_migrations'), false);
  });

  it('numbers the rows of two tables from the sequence they share', async () => {
    const crm = dumboSchema.schema('crm', {
      messages: tableWithPosition('messages'),
      archive: tableWithPosition('archive'),
    });
    await schemaComponentMigrator({ pool, component: crm }).migrate();

    const insert = async (table: string) =>
      (
        await pool.execute.command<{ position: bigint }>(
          SQL`INSERT INTO crm.${SQL.identifier(table)} DEFAULT VALUES RETURNING position`,
        )
      ).rows[0]!.position;

    assert.strictEqual(await insert('messages'), 100n);
    assert.strictEqual(await insert('archive'), 110n);
    const { rows } = await pool.execute.query(
      SQL`SELECT ${position.withDatabaseSchemaName('crm').nextValue} AS next`,
    );
    assert.deepStrictEqual(rows, [{ next: 120n }]);

    const again = await schemaComponentMigrator({
      pool,
      component: crm,
    }).migrate();
    assert.deepStrictEqual(again.applied, []);
  });

  it('accepts migrations that were applied', async () => {
    await schemaComponentMigrator({ pool, component: users }).migrate();
    const migrator = schemaComponentMigrator({ pool, component: users });

    await assert.doesNotReject(migrator.ensureMigrated());
  });

  it('overrides recorded hashes of migrations whose SQL changed without running them again', async () => {
    await schemaComponentMigrator({ pool, component: users }).migrate();
    const migrator = schemaComponentMigrator({
      pool,
      component: usersWithChangedSQL,
    });

    const result = await migrator.migrate({ overrideMigrationHashes: true });

    assert.deepEqual(result.applied, []);
    assert.deepEqual(
      result.skipped.map(({ name }) => name),
      ['users:create'],
    );
    await assert.doesNotReject(
      schemaComponentMigrator({
        pool,
        component: usersWithChangedSQL,
      }).ensureMigrated(),
    );
  });

  it('keeps recorded hashes in a dry run that overrides them', async () => {
    await schemaComponentMigrator({ pool, component: users }).migrate();
    const migrator = schemaComponentMigrator({
      pool,
      component: usersWithChangedSQL,
    });

    await migrator.migrate({
      overrideMigrationHashes: true,
      dryRun: 'transactional',
    });

    await assert.rejects(
      schemaComponentMigrator({
        pool,
        component: usersWithChangedSQL,
      }).ensureMigrated(),
      InvalidOperationError,
    );
  });

  it('finds migration history in a migration table in another database schema', async () => {
    const migrationTable = { schemaName: 'ops' };
    await schemaComponentMigrator({
      pool,
      component: users,
      migrationTable,
    }).migrate();
    const migrator = schemaComponentMigrator({
      pool,
      component: users,
      migrationTable,
    });

    await assert.doesNotReject(migrator.ensureMigrated());
  });

  it('reports pending migrations when only a migration table in another database schema has their history', async () => {
    await schemaComponentMigrator({
      pool,
      component: users,
      migrationTable: { schemaName: 'ops' },
    }).migrate();
    const migrator = schemaComponentMigrator({ pool, component: users });

    await assert.rejects(migrator.ensureMigrated(), PendingMigrationsError);
  });

  it('finds unqualified migration history through the search path of the configured executor', async () => {
    await pool.withConnection(async ({ execute }) => {
      await execute.command(
        SQL`CREATE SCHEMA alternate; SET search_path TO alternate`,
      );
      await schemaComponentMigrator({
        pool,
        component: users,
        execute,
      }).migrate();
      const migrator = schemaComponentMigrator({
        pool,
        component: users,
        execute,
      });

      await assert.doesNotReject(migrator.ensureMigrated());

      await execute.command(SQL`SET search_path TO public`);
    });
  });

  it('does not wait for the migration lock when migrations were already applied', async () => {
    const lock = { options: { lockId: 42, timeoutMS: 100 } };
    await schemaComponentMigrator({ pool, component: users, lock }).migrate();

    await pool.withConnection(async ({ execute }) => {
      await execute.query(SQL`SELECT pg_advisory_lock(42)`);
      const migrator = schemaComponentMigrator({
        pool,
        component: users,
        lock,
      });

      await assert.doesNotReject(migrator.migrate());

      await execute.query(SQL`SELECT pg_advisory_unlock(42)`);
    });
  });
});
