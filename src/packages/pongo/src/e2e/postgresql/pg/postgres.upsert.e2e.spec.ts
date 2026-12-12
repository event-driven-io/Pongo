import { PostgreSQLConnectionString } from '@event-driven-io/dumbo/pg';
import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'assert';
import console from 'console';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  ObjectId,
  pongoClient,
  pongoSchema,
  type PongoClient,
  type PongoCollection,
  type PongoDb,
  type WithId,
} from '../../../';
import { pongoDriver } from '../../../pg';

type User = {
  _id?: string;
  name: string;
  age: number;
  _version?: bigint;
};

describe('Upsert Operations (native API)', () => {
  let database: SharedPostgreSQLDatabase;
  let postgresConnectionString: PostgreSQLConnectionString;
  let client: PongoClient;

  let pongoDb: PongoDb;
  let users: PongoCollection<User>;

  let user: User;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    postgresConnectionString = PostgreSQLConnectionString(
      database.connectionString,
    );

    const dbName = database.databaseName;

    client = pongoClient({
      driver: pongoDriver,
      connectionString: postgresConnectionString,
      schema: {
        autoMigration: 'CreateOrUpdate',
        definition: pongoSchema.client({
          database: pongoSchema.db(dbName, {
            collections: {
              users: pongoSchema.collection<User>('users'),
            },
          }),
        }),
      },
    });
    await client.connect();

    pongoDb = client.db(dbName);
    await pongoDb.schema.migrate();
    users = pongoDb.collection<User>('users');
  });

  beforeEach(() => {
    user = {
      _id: ObjectId(),
      name: 'Anita',
      age: 25,
    };
  });

  afterAll(async () => {
    try {
      await client.close();
      await database.close();
    } catch (error) {
      console.log(error);
    }
  });

  describe('insertOne with upsert', () => {
    it('inserts a new document at version 1', async () => {
      const result = await users.insertOne(user, { upsert: true });

      assert(result.successful);
      assert(result.insertedId === user._id);
      assert(result.nextExpectedVersion === 1n);

      const doc = await users.findOne({ _id: user._id });
      assert.deepStrictEqual(doc, { ...user, _version: 1n });
    });

    it('replaces an existing document and bumps the version', async () => {
      await users.insertOne(user);

      const replacement = { ...user, name: 'Cruella', age: 40 };
      const result = await users.insertOne(replacement, { upsert: true });

      assert(result.successful);
      assert(result.insertedId === user._id);
      assert(result.nextExpectedVersion === 2n);

      const doc = await users.findOne({ _id: user._id });
      assert.deepStrictEqual(doc, { ...replacement, _version: 2n });
    });
  });

  describe('insertMany with upsert', () => {
    it('inserts new and replaces existing in one call without duplicates', async () => {
      const existing = { ...user, _id: ObjectId() };
      await users.insertOne(existing);

      const newDoc = { ...user, _id: ObjectId(), name: 'New', age: 20 };
      const existingReplacement = { ...existing, name: 'Updated', age: 99 };

      const result = await users.insertMany([newDoc, existingReplacement], {
        upsert: true,
      });

      assert(result.successful);
      assert(result.insertedCount === 2);
      assert(result.insertedIds.includes(newDoc._id));
      assert(result.insertedIds.includes(existing._id));

      const newlyInserted = await users.findOne({ _id: newDoc._id });
      assert.deepStrictEqual(newlyInserted, { ...newDoc, _version: 1n });

      const replaced = await users.findOne({ _id: existing._id });
      assert.deepStrictEqual(replaced, {
        ...existingReplacement,
        _version: 2n,
      });

      const all = await users.find({
        _id: { $in: [newDoc._id, existing._id] },
      });
      assert(all.length === 2);
    });
  });

  describe('replaceOne with upsert and NO expectedVersion', () => {
    it('inserts when the document is absent', async () => {
      const id = ObjectId();
      const doc = { name: 'Ghost', age: 33 };

      const result = await users.replaceOne({ _id: id }, doc, {
        upsert: true,
      });

      assert(result.successful);
      assert(result.matchedCount === 0);
      assert(result.modifiedCount === 0);
      assert(result.upsertedCount === 1);
      assert(result.upsertedId === id);
      assert(result.nextExpectedVersion === 1n);

      const stored = await users.findOne({ _id: id });
      assert.deepStrictEqual(stored, { ...doc, _id: id, _version: 1n });
    });

    it('replaces and bumps the version when the document is present', async () => {
      await users.insertOne(user);

      const result = await users.replaceOne(
        { _id: user._id! },
        { name: user.name, age: 31 },
        { upsert: true },
      );

      assert(result.successful);
      assert(result.matchedCount === 1);
      assert(result.modifiedCount === 1);
      assert(result.upsertedCount === 0);
      assert(result.upsertedId === null);

      const doc = await users.findOne({ _id: user._id! });
      assert.deepStrictEqual(doc, {
        _id: user._id,
        name: user.name,
        age: 31,
        _version: 2n,
      });
    });
  });

  describe('replaceOne with upsert and expectedVersion (version check governs)', () => {
    it('conflicts and does NOT insert when the document is absent', async () => {
      const id = ObjectId();

      const result = await users.replaceOne(
        { _id: id },
        { name: 'Ghost', age: 33 },
        { upsert: true, expectedVersion: 1n },
      );

      assert(result.successful === false);

      const stored = await users.findOne({ _id: id });
      assert(stored === null);
    });

    it('conflicts and leaves the row untouched when expectedVersion is wrong', async () => {
      await users.insertOne(user);

      const result = await users.replaceOne(
        { _id: user._id! },
        { name: 'Cruella', age: 40 },
        { upsert: true, expectedVersion: 999n },
      );

      assert(result.successful === false);

      const doc = await users.findOne({ _id: user._id! });
      assert.deepStrictEqual(doc, { ...user, _version: 1n });

      const all = await users.find({ _id: user._id! });
      assert(all.length === 1);
    });

    it('replaces when expectedVersion matches', async () => {
      await users.insertOne(user);

      const result = await users.replaceOne(
        { _id: user._id! },
        { name: user.name, age: 31 },
        { upsert: true, expectedVersion: 1n },
      );

      assert(result.successful);

      const doc = await users.findOne({ _id: user._id! });
      assert.deepStrictEqual(doc, {
        _id: user._id,
        name: user.name,
        age: 31,
        _version: 2n,
      });
    });
  });

  describe('replaceMany with upsert', () => {
    it('writes a versionless batch mixing new and existing without duplicates', async () => {
      const existing = { ...user, _id: ObjectId() };
      await users.insertOne(existing);

      const newId = ObjectId();
      const docs: Array<WithId<User>> = [
        { _id: existing._id, name: 'Updated', age: 30 },
        { _id: newId, name: 'Fresh', age: 21 },
      ];

      const result = await users.replaceMany(docs, { upsert: true });

      assert(result.successful);
      assert(result.modifiedIds.includes(existing._id));
      assert(result.modifiedIds.includes(newId));
      assert.strictEqual(result.upsertedCount, 1);
      assert.deepStrictEqual(result.upsertedIds, [newId]);
      assert(result.conflictIds.length === 0);

      const updated = await users.findOne({ _id: existing._id });
      assert.strictEqual(updated?.name, 'Updated');

      const fresh = await users.findOne({ _id: newId });
      assert.strictEqual(fresh?.name, 'Fresh');

      const all = await users.find({ _id: { $in: [existing._id, newId] } });
      assert(all.length === 2);
    });

    it('throws when the batch mixes versioned and versionless documents', async () => {
      const existing = { ...user, _id: ObjectId() };
      await users.insertOne(existing);

      const mixed = [
        { _id: existing._id, name: 'Versioned', age: 30, _version: 1n },
        { _id: ObjectId(), name: 'Versionless', age: 21 },
      ] as unknown as Array<WithId<User>>;

      await assert.rejects(() => users.replaceMany(mixed, { upsert: true }));
    });
  });

  describe('replaceOne with upsert and non-_id filter', () => {
    it('inserts when no document matches the filter', async () => {
      const uniqueName = `Absent-${ObjectId()}`;
      const result = await users.replaceOne(
        { name: uniqueName },
        { name: uniqueName, age: 29 },
        { upsert: true },
      );

      assert.strictEqual(result.successful, true);
      assert.strictEqual(result.matchedCount, 0);
      assert.strictEqual(result.modifiedCount, 0);
      assert.strictEqual(result.upsertedCount, 1);
      assert(result.upsertedId !== null);
      assert.strictEqual(result.nextExpectedVersion, 1n);

      const stored = await users.findOne({ _id: result.upsertedId });
      assert.deepStrictEqual(stored, {
        _id: result.upsertedId,
        name: uniqueName,
        age: 29,
        _version: 1n,
      });
    });

    it('replaces the matching document without creating duplicates', async () => {
      const uniqueName = `Existing-${ObjectId()}`;
      const existingId = ObjectId();
      await users.insertOne({ _id: existingId, name: uniqueName, age: 25 });

      const result = await users.replaceOne(
        { name: uniqueName },
        { name: uniqueName, age: 36 },
        { upsert: true },
      );

      assert.strictEqual(result.successful, true);
      assert.strictEqual(result.matchedCount, 1);
      assert.strictEqual(result.modifiedCount, 1);
      assert.strictEqual(result.upsertedCount, 0);
      assert.strictEqual(result.upsertedId, null);
      assert.strictEqual(result.nextExpectedVersion, 2n);

      const matches = await users.find({ name: uniqueName });
      assert.strictEqual(matches.length, 1);
      assert.deepStrictEqual(matches[0], {
        _id: existingId,
        name: uniqueName,
        age: 36,
        _version: 2n,
      });
    });
  });

  describe('Concurrent upsert operations', () => {
    it('counts exactly one upsert when concurrent replaceOne calls target the same absent _id', async () => {
      const id = ObjectId();
      const concurrency = 10;

      const results = await Promise.all(
        Array.from({ length: concurrency }, (_, index) =>
          users.replaceOne(
            { _id: id },
            { name: `Concurrent-${index}`, age: 20 + index },
            { upsert: true },
          ),
        ),
      );

      assert.strictEqual(
        results.every((r) => r.successful),
        true,
      );

      const upserts = results.filter((r) => r.upsertedCount === 1);
      const updates = results.filter((r) => r.modifiedCount === 1);

      assert.strictEqual(upserts.length, 1);
      assert.strictEqual(upserts[0]!.upsertedId, id);
      assert.strictEqual(upserts[0]!.matchedCount, 0);
      assert.strictEqual(upserts[0]!.modifiedCount, 0);

      assert.strictEqual(updates.length, concurrency - 1);
      for (const update of updates) {
        assert.strictEqual(update.upsertedCount, 0);
        assert.strictEqual(update.upsertedId, null);
        assert.strictEqual(update.matchedCount, 1);
      }

      const docs = await users.find({ _id: id });
      assert.strictEqual(docs.length, 1);
      assert.strictEqual(docs[0]!._version, BigInt(concurrency));
    });

    it('replaces without duplicates when concurrent replaceOne calls target an existing document by non-_id filter', async () => {
      const uniqueName = `ConcurrentNonId-${ObjectId()}`;
      const existingId = ObjectId();
      await users.insertOne({ _id: existingId, name: uniqueName, age: 20 });

      const concurrency = 8;
      const results = await Promise.all(
        Array.from({ length: concurrency }, (_, index) =>
          users.replaceOne(
            { name: uniqueName },
            { name: uniqueName, age: 30 + index },
            { upsert: true },
          ),
        ),
      );

      assert.strictEqual(
        results.every((r) => r.successful),
        true,
      );
      assert.strictEqual(
        results.reduce((sum, r) => sum + r.upsertedCount, 0),
        0,
      );
      assert.strictEqual(
        results.reduce((sum, r) => sum + Number(r.modifiedCount), 0),
        concurrency,
      );

      const docs = await users.find({ name: uniqueName });
      assert.strictEqual(docs.length, 1);
      assert.strictEqual(docs[0]!._id, existingId);
      assert.strictEqual(docs[0]!._version, BigInt(concurrency + 1));
    });

    it('counts each new _id as upserted exactly once across concurrent replaceMany batches', async () => {
      const ids = [ObjectId(), ObjectId(), ObjectId()].sort();
      const concurrency = 5;

      const results = await Promise.all(
        Array.from({ length: concurrency }, (_, index) =>
          users.replaceMany(
            ids.map((id) => ({
              _id: id,
              name: `Batch-${index}`,
              age: 20 + index,
            })),
            { upsert: true },
          ),
        ),
      );

      assert.strictEqual(
        results.every((r) => r.successful),
        true,
      );

      const allUpsertedIds = results.flatMap((r) => r.upsertedIds).sort();
      assert.deepStrictEqual(allUpsertedIds, ids);
      assert.strictEqual(
        results.reduce((sum, r) => sum + r.upsertedCount, 0),
        ids.length,
      );

      const stored = await users.find({ _id: { $in: ids } });
      assert.strictEqual(stored.length, ids.length);
      for (const doc of stored) {
        assert.strictEqual(doc._version, BigInt(concurrency));
      }
    });
  });

  describe('Transactional upsert operations', () => {
    it('tracks insert then update accurately within the same committed transaction', async () => {
      const id = ObjectId();
      const uniqueName = `TxCommit-${ObjectId()}`;

      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          const first = await users.replaceOne(
            { _id: id },
            { name: uniqueName, age: 21 },
            { upsert: true, session },
          );
          assert.strictEqual(first.upsertedCount, 1);
          assert.strictEqual(first.upsertedId, id);
          assert.strictEqual(first.matchedCount, 0);
          assert.strictEqual(first.modifiedCount, 0);
          assert.strictEqual(first.nextExpectedVersion, 1n);

          const second = await users.replaceOne(
            { _id: id },
            { name: uniqueName, age: 22 },
            { upsert: true, session },
          );
          assert.strictEqual(second.upsertedCount, 0);
          assert.strictEqual(second.upsertedId, null);
          assert.strictEqual(second.matchedCount, 1);
          assert.strictEqual(second.modifiedCount, 1);
          assert.strictEqual(second.nextExpectedVersion, 2n);

          const third = await users.replaceOne(
            { name: uniqueName },
            { name: uniqueName, age: 23 },
            { upsert: true, session },
          );
          assert.strictEqual(third.upsertedCount, 0);
          assert.strictEqual(third.upsertedId, null);
          assert.strictEqual(third.matchedCount, 1);
          assert.strictEqual(third.modifiedCount, 1);
          assert.strictEqual(third.nextExpectedVersion, 3n);
        });
      } finally {
        await session.endSession();
      }

      const docs = await users.find({ name: uniqueName });
      assert.strictEqual(docs.length, 1);
      assert.deepStrictEqual(docs[0], {
        _id: id,
        name: uniqueName,
        age: 23,
        _version: 3n,
      });
    });

    it('reverts upserted inserts and updates when a transaction rolls back', async () => {
      const existingId = ObjectId();
      const newId = ObjectId();
      await users.insertOne({
        _id: existingId,
        name: 'BeforeRollback',
        age: 10,
      });

      const session = client.startSession();
      try {
        await assert.rejects(
          () =>
            session.withTransaction(async () => {
              const inserted = await users.replaceOne(
                { _id: newId },
                { name: 'RolledBackInsert', age: 11 },
                { upsert: true, session },
              );
              assert.strictEqual(inserted.upsertedCount, 1);

              const updated = await users.replaceOne(
                { _id: existingId },
                { name: 'RolledBackUpdate', age: 12 },
                { upsert: true, session },
              );
              assert.strictEqual(updated.upsertedCount, 0);
              assert.strictEqual(updated.modifiedCount, 1);

              throw new Error('force rollback');
            }),
          /force rollback/,
        );
      } finally {
        await session.endSession();
      }

      const absentDoc = await users.findOne({ _id: newId });
      assert.strictEqual(absentDoc, null);

      const intactDoc = await users.findOne({ _id: existingId });
      assert.deepStrictEqual(intactDoc, {
        _id: existingId,
        name: 'BeforeRollback',
        age: 10,
        _version: 1n,
      });

      const afterRollback = await users.replaceOne(
        { _id: newId },
        { name: 'InsertedAfterRollback', age: 15 },
        { upsert: true },
      );
      assert.strictEqual(afterRollback.upsertedCount, 1);
      assert.strictEqual(afterRollback.upsertedId, newId);
      assert.strictEqual(afterRollback.nextExpectedVersion, 1n);
    });
  });
});
