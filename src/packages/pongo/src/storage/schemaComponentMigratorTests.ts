import {
  InvalidOperationError,
  PendingMigrationsError,
  SQL,
  type MigrationStyle,
} from '@event-driven-io/dumbo';
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { PongoClient } from '../core';

type User = { name: string };
type Order = { total: number };

const assertRejectsWithPendingMigrations = (
  operation: Promise<unknown>,
  migrationNames: string[],
) =>
  assert.rejects(operation, (error) => {
    assert.ok(error instanceof PendingMigrationsError);
    assert.deepEqual(
      error.pendingMigrations.map(({ name }) => name),
      migrationNames,
    );
    return true;
  });

export const schemaComponentMigratorTests = (options: {
  client: (
    autoMigration: MigrationStyle,
    schema?: { ignoreMigrationHashMismatch?: boolean },
  ) => PongoClient;
  tables: () => Promise<string[]>;
  supportsRollback?: boolean;
}) => {
  describe('with automatic migration disabled', () => {
    it('reports pending migrations of registered collections', async () => {
      const db = options.client('None').db();
      db.collection<User>('users');

      await assertRejectsWithPendingMigrations(db.schema.ensureMigrated(), [
        'table:pongo_collection:users:create',
      ]);
    });

    it('runs collection operations without reading the migration history', async () => {
      const provisioningDb = options.client('None').db();
      provisioningDb.collection<User>('users');
      await provisioningDb.schema.migrate();
      await provisioningDb.sql.command(SQL`DROP TABLE dmb_migrations`);
      const users = options.client('None').db().collection<User>('users');

      await users.insertOne({ name: 'Oskar' });

      assert.equal((await users.findOne({ name: 'Oskar' }))?.name, 'Oskar');
      assert.ok(!(await options.tables()).includes('dmb_migrations'));
    });

    it('fails collection operations on a missing table without creating tables', async () => {
      const users = options.client('None').db().collection<User>('users');

      await assert.rejects(
        users.insertOne({ name: 'Oskar' }),
        (error) => !(error instanceof PendingMigrationsError),
      );

      assert.deepEqual(await options.tables(), []);
    });

    it('runs raw SQL without reading the migration history', async () => {
      const db = options.client('None').db();
      db.collection<User>('users');

      const rows = await db.sql.query<{ one: number }>(SQL`SELECT 1 AS one`);

      assert.equal(rows.length, 1);
      assert.deepEqual(await options.tables(), []);
    });

    it('runs operations on collections migrated by another client', async () => {
      const provisioningDb = options.client('None').db();
      provisioningDb.collection<User>('users');
      await provisioningDb.schema.migrate();
      const users = options.client('None').db().collection<User>('users');

      await users.insertOne({ name: 'Oskar' });

      assert.equal((await users.findOne({ name: 'Oskar' }))?.name, 'Oskar');
    });

    it('runs operations on a collection migrated through its schema', async () => {
      const users = options.client('None').db().collection<User>('users');
      await users.schema.migrate();

      await users.insertOne({ name: 'Oskar' });

      assert.equal((await users.findOne({ name: 'Oskar' }))?.name, 'Oskar');
    });

    it('reports a collection registered after migrations were ensured', async () => {
      const db = options.client('None').db();
      db.collection<User>('users');
      await db.schema.migrate();
      await db.schema.ensureMigrated();

      db.collection<Order>('orders');

      await assertRejectsWithPendingMigrations(db.schema.ensureMigrated(), [
        'table:pongo_collection:orders:create',
      ]);
    });
  });

  describe('with automatic migration check', () => {
    it('rejects collection operations without creating tables while migrations are pending', async () => {
      const users = options
        .client('EnsureMigrated')
        .db()
        .collection<User>('users');

      await assertRejectsWithPendingMigrations(
        users.insertOne({ name: 'Oskar' }),
        ['table:pongo_collection:users:create'],
      );

      assert.deepEqual(await options.tables(), []);
    });

    it('rejects raw SQL while migrations are pending', async () => {
      const db = options.client('EnsureMigrated').db();
      db.collection<User>('users');

      await assert.rejects(
        db.sql.query(SQL`SELECT 1 AS one`),
        PendingMigrationsError,
      );
    });

    it('runs operations on collections migrated by another client', async () => {
      const provisioningDb = options.client('None').db();
      provisioningDb.collection<User>('users');
      await provisioningDb.schema.migrate();
      const users = options
        .client('EnsureMigrated')
        .db()
        .collection<User>('users');

      await users.insertOne({ name: 'Oskar' });

      assert.equal((await users.findOne({ name: 'Oskar' }))?.name, 'Oskar');
    });
  });

  describe('with automatic migration', () => {
    it('reports pending migrations on ensuring without creating tables', async () => {
      const db = options.client('CreateOrUpdate').db();
      db.collection<User>('users');

      await assertRejectsWithPendingMigrations(db.schema.ensureMigrated(), [
        'table:pongo_collection:users:create',
      ]);

      assert.deepEqual(await options.tables(), []);
    });

    it('creates a collection registered after earlier operations', async () => {
      const db = options.client('CreateOrUpdate').db();
      await db.collection<User>('users').insertOne({ name: 'Oskar' });
      const orders = db.collection<Order>('orders');

      await orders.insertOne({ total: 10 });

      assert.equal((await orders.findOne({ total: 10 }))?.total, 10);
    });

    it('creates registered collections before running raw SQL', async () => {
      const db = options.client('CreateOrUpdate').db();
      db.collection<User>('users');

      const rows = await db.sql.query(SQL`SELECT * FROM users`);

      assert.deepEqual(rows, []);
    });
  });

  describe('with a changed migration hash', () => {
    const migrateUsersAndChangeTheirHash = async () => {
      const provisioningDb = options.client('None').db();
      provisioningDb.collection<User>('users');
      await provisioningDb.schema.migrate();
      await provisioningDb.sql.command(
        SQL`UPDATE dmb_migrations SET sql_hash = 'changed'`,
      );
    };

    it('runs collection operations when the client ignores hash mismatches', async () => {
      await migrateUsersAndChangeTheirHash();
      const users = options
        .client('CreateOrUpdate', { ignoreMigrationHashMismatch: true })
        .db()
        .collection<User>('users');

      await users.insertOne({ name: 'Oskar' });

      assert.equal((await users.findOne({ name: 'Oskar' }))?.name, 'Oskar');
    });

    it('rejects collection operations when the client does not ignore hash mismatches', async () => {
      await migrateUsersAndChangeTheirHash();
      const users = options
        .client('CreateOrUpdate')
        .db()
        .collection<User>('users');

      await assert.rejects(
        users.insertOne({ name: 'Oskar' }),
        InvalidOperationError,
      );
    });

    it('ensures migrations when the client ignores hash mismatches', async () => {
      await migrateUsersAndChangeTheirHash();
      const db = options
        .client('EnsureMigrated', { ignoreMigrationHashMismatch: true })
        .db();
      db.collection<User>('users');

      await db.schema.ensureMigrated();
    });

    it('runs collection operations without ignoring hash mismatches after a migration overrode the hashes', async () => {
      await migrateUsersAndChangeTheirHash();
      const db = options.client('None').db();
      db.collection<User>('users');
      await db.schema.migrate({ overrideMigrationHashes: true });
      const users = options
        .client('CreateOrUpdate')
        .db()
        .collection<User>('users');

      await users.insertOne({ name: 'Oskar' });

      assert.equal((await users.findOne({ name: 'Oskar' }))?.name, 'Oskar');
    });

    it('rejects a migration that does not ignore hash mismatches although the client does', async () => {
      await migrateUsersAndChangeTheirHash();
      const db = options
        .client('None', { ignoreMigrationHashMismatch: true })
        .db();
      db.collection<User>('users');

      await assert.rejects(
        db.schema.migrate({ ignoreMigrationHashMismatch: false }),
        InvalidOperationError,
      );
    });
  });

  if (options.supportsRollback !== false) {
    describe('with sessions', () => {
      it('does not apply migrations in a dry run', async () => {
        const client = options.client('None');
        const db = client.db();
        db.collection<User>('users');

        await client.withSession((session) =>
          db.schema.migrate({
            session,
            dryRun: 'transactional',
          }),
        );

        assert.deepEqual(await options.tables(), []);
      });

      it('reports pending migrations after a migration in a rolled-back transaction', async () => {
        const client = options.client('None');
        const db = client.db();
        db.collection<User>('users');
        await client.withSession(async (session) => {
          session.startTransaction();
          await db.schema.migrate({
            session,
          });
          await session.abortTransaction();
        });

        await assertRejectsWithPendingMigrations(db.schema.ensureMigrated(), [
          'table:pongo_collection:users:create',
        ]);
      });

      it('runs operations on a collection first used in a rolled-back transaction', async () => {
        const client = options.client('CreateOrUpdate');
        const users = client.db().collection<User>('users');
        await client.withSession(async (session) => {
          session.startTransaction();
          await users.insertOne({ name: 'Oskar' }, { session });
          await session.abortTransaction();
        });

        await users.insertOne({ name: 'Anita' });

        assert.deepEqual(
          (await users.find({})).map(({ name }) => name),
          ['Anita'],
        );
      });

      it('keeps a collection usable after the transaction that first used it, after another write, rolled back', async () => {
        const client = options.client('CreateOrUpdate');
        const db = client.db();
        const users = db.collection<User>('users');
        await users.insertOne({ name: 'Oskar' });

        await client.withSession(async (session) => {
          session.startTransaction();
          await users.insertOne({ name: 'Anita' }, { session });
          await db
            .collection<Order>('orders')
            .insertOne({ total: 10 }, { session });
          await session.abortTransaction();
        });

        const orders = db.collection<Order>('orders');
        await orders.insertOne({ total: 20 });
        assert.deepEqual(
          (await orders.find({})).map(({ total }) => total),
          [20],
        );
      });

      it('creates a collection registered inside a transaction that has written', async () => {
        const client = options.client('CreateOrUpdate');
        const db = client.db();
        const users = db.collection<User>('users');
        await users.insertOne({ name: 'Oskar' });

        await client.withSession((session) =>
          session.withTransaction(async (session) => {
            await users.insertOne({ name: 'Anita' }, { session });
            await db
              .collection<Order>('orders')
              .insertOne({ total: 10 }, { session });
          }),
        );

        const orders = db.collection<Order>('orders');
        assert.equal((await orders.findOne({ total: 10 }))?.total, 10);
      });
    });
  }
};
