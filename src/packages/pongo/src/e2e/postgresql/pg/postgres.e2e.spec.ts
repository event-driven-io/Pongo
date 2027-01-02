import {
  DataError,
  DumboError,
  InvalidOperationError,
  QueryCanceledError,
  SQL,
} from '@event-driven-io/dumbo';
import { PostgreSQLConnectionString } from '@event-driven-io/dumbo/pg';
import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'assert';
import console from 'console';
import type { Filter } from 'mongodb';
import pg from 'pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  forgedNumberSubquery,
  forgedJSONList,
  forgedRawToken,
  forgedSQL,
  pathOf100Parts,
  pathOf101Parts,
  pathWith9NumericParts,
  standardDocuments,
  tooManyNumericPartsMessage,
  tooManyPartsMessage,
  type FilterDocument,
} from '../../filterCompatibility.cases';
import {
  cloneInsertOneSpecialCharacterDocument,
  insertOneSpecialCharacterCases,
  pickInsertOneRoundTripFields,
  type InsertOneSpecialCharacterDocument,
} from '../../insertOneSpecialCharacters.cases';
import {
  pongoClient,
  type ObjectId,
  type PongoClient,
  PongoError,
  type FindOptions,
  type PongoCollection,
  type PongoDb,
  type PongoFilter,
  type PongoUpdate,
} from '../../..';
import { pongoSchema } from '../../../core';
import { pongoDriver } from '../../../pg';
import { MongoClient, type Db } from '../../../shim';

type History = { street: string };
type Address = {
  city: string;
  street?: string;
  zip?: string;
  history?: History[];
};

const isQueryCanceledError = (error: unknown) =>
  DumboError.isInstanceOf(error, { errorType: QueryCanceledError.ErrorType });

type Order = { _id: string; customerId: string; total: number };

type User = {
  _id?: string;
  name: string;
  age: number;
  address?: Address;
  tags?: string[];
  bigInt?: bigint;
  date?: Date;
};

type SpecialCharacterWriteDocument = InsertOneSpecialCharacterDocument & {
  group?: string;
};

describe('MongoDB Compatibility Tests', () => {
  let database: SharedPostgreSQLDatabase;
  let postgresConnectionString: PostgreSQLConnectionString;
  let client: PongoClient;
  let shim: MongoClient;

  let pongoDb: PongoDb;
  let mongoDb: Db;
  let dbName: string;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    postgresConnectionString = PostgreSQLConnectionString(
      database.connectionString,
    );
    client = pongoClient({
      driver: pongoDriver,
      connectionString: postgresConnectionString,
    });
    shim = new MongoClient(postgresConnectionString);
    await client.connect();
    await shim.connect();

    dbName = database.databaseName;

    pongoDb = client.db(dbName);
    mongoDb = shim.db(dbName);
  });

  afterAll(async () => {
    try {
      await client.close();
      await shim.close();
      //await endAllPools();
      await database.close();
    } catch (error) {
      console.log(error);
    }
  });

  describe('FindOne', () => {
    it('should return null when does not exist', async () => {
      const pongoCollection = pongoDb.collection<User>('findOne');
      const mongoCollection = mongoDb.collection<User>('shimFindOne');
      const nonExistingId = uuid() as unknown as ObjectId;

      const pongoDoc = await pongoCollection.findOne({
        _id: nonExistingId,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: nonExistingId,
      });
      assert.equal(pongoDoc, null);
      assert.equal(mongoDoc, null);
    });
  });

  describe('Insert Operations', () => {
    it('should insert a document with id into both PostgreSQL and MongoDB', async () => {
      const pongoCollection = pongoDb.collection<User>('insertOne');
      const mongoCollection = mongoDb.collection<User>('shiminsertOne');
      const _id = new Date().toISOString();
      const doc: User = {
        _id: new Date().toISOString(),
        name: 'Anita',
        age: 25,
      };
      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);
      assert(pongoInsertResult.insertedId);
      assert(mongoInsertResult.insertedId);
      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });
      assert.ok(pongoDoc);
      assert.ok(mongoDoc);
      assert.deepStrictEqual(
        {
          name: pongoDoc.name,
          age: pongoDoc.age,
        },
        {
          name: mongoDoc.name,
          age: mongoDoc.age,
        },
      );
    });

    it('should insert a document into both PostgreSQL and MongoDB', async () => {
      const pongoCollection = pongoDb.collection<User>('insertOne');
      const mongoCollection = mongoDb.collection<User>('shiminsertOne');
      const doc = { name: 'Anita', age: 25 };
      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);
      assert(pongoInsertResult.insertedId);
      assert(mongoInsertResult.insertedId);
      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });
      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
        },
        {
          name: mongoDoc!.name,
          age: mongoDoc!.age,
        },
      );
    });

    describe('insertOne special character round trips', () => {
      for (const testCase of insertOneSpecialCharacterCases) {
        it(`should preserve ${testCase.name}`, async () => {
          const pongoCollection =
            pongoDb.collection<InsertOneSpecialCharacterDocument>(
              'insertOneSpecialCharacters',
            );
          const document = cloneInsertOneSpecialCharacterDocument(
            testCase.document,
          );

          const insertResult = await pongoCollection.insertOne(document);
          const insertedId = insertResult.insertedId;
          assert.ok(insertedId);

          const pongoDoc = await pongoCollection.findOne({
            _id: insertedId,
          });

          assert.ok(pongoDoc);
          assert.deepStrictEqual(
            pickInsertOneRoundTripFields(pongoDoc),
            pickInsertOneRoundTripFields(document),
          );
        });
      }
    });

    describe('common write special character round trips', () => {
      it('find queries should match special character values', async () => {
        const pongoCollection =
          pongoDb.collection<InsertOneSpecialCharacterDocument>(
            'findSpecialCharacters',
          );
        const documents = insertOneSpecialCharacterCases.map(({ document }) =>
          cloneInsertOneSpecialCharacterDocument(document),
        );

        await pongoCollection.insertMany(documents);

        for (const document of documents) {
          const byName = await pongoCollection.findOne({
            name: document.name,
          });
          const byNestedCity = await pongoCollection.findOne({
            address: { city: document.address.city },
          });
          const byArrayValue = await pongoCollection.findOne({
            tags: document.tags[0]!,
          });

          assert.ok(byName);
          assert.ok(byNestedCity);
          assert.ok(byArrayValue);
          assert.deepStrictEqual(
            pickInsertOneRoundTripFields(byName),
            pickInsertOneRoundTripFields(document),
          );
          assert.deepStrictEqual(
            pickInsertOneRoundTripFields(byNestedCity),
            pickInsertOneRoundTripFields(document),
          );
          assert.deepStrictEqual(
            pickInsertOneRoundTripFields(byArrayValue),
            pickInsertOneRoundTripFields(document),
          );
        }
      });

      it('insertMany should preserve every special character case', async () => {
        const pongoCollection =
          pongoDb.collection<InsertOneSpecialCharacterDocument>(
            'insertManySpecialCharacters',
          );
        const documents = insertOneSpecialCharacterCases.map(({ document }) =>
          cloneInsertOneSpecialCharacterDocument(document),
        );

        const insertResult = await pongoCollection.insertMany(documents);
        const insertedIds = Object.values(insertResult.insertedIds);
        const pongoDocs = await Promise.all(
          insertedIds.map((_id) => pongoCollection.findOne({ _id })),
        );

        assert.deepStrictEqual(
          pongoDocs.map((doc) => pickInsertOneRoundTripFields(doc!)),
          documents.map(pickInsertOneRoundTripFields),
        );
      });

      it('updateOne should preserve every special character case', async () => {
        const pongoCollection =
          pongoDb.collection<SpecialCharacterWriteDocument>(
            'updateOneSpecialCharacters',
          );

        for (const [
          index,
          testCase,
        ] of insertOneSpecialCharacterCases.entries()) {
          const document = cloneInsertOneSpecialCharacterDocument(
            testCase.document,
          );
          const insertResult = await pongoCollection.insertOne({
            name: `seed-${index}`,
            age: 0,
          } as SpecialCharacterWriteDocument);
          const insertedId = insertResult.insertedId;
          assert.ok(insertedId);

          await pongoCollection.updateOne(
            { _id: insertedId },
            { $set: document },
          );

          const pongoDoc = await pongoCollection.findOne({
            _id: insertedId,
          });

          assert.ok(pongoDoc);
          assert.deepStrictEqual(
            pickInsertOneRoundTripFields(pongoDoc),
            pickInsertOneRoundTripFields(document),
          );
        }
      });

      it('updateMany should preserve every special character case', async () => {
        const pongoCollection =
          pongoDb.collection<SpecialCharacterWriteDocument>(
            'updateManySpecialCharacters',
          );

        for (const [
          index,
          testCase,
        ] of insertOneSpecialCharacterCases.entries()) {
          const group = `update-many-${index}`;
          const document = cloneInsertOneSpecialCharacterDocument(
            testCase.document,
          );

          await pongoCollection.insertMany([
            { name: `seed-${index}-a`, age: 0, group },
            { name: `seed-${index}-b`, age: 0, group },
          ] as SpecialCharacterWriteDocument[]);

          await pongoCollection.updateMany({ group }, { $set: document });

          const pongoDocs = await pongoCollection.find({ group });

          assert.deepStrictEqual(
            pongoDocs.map((doc) => pickInsertOneRoundTripFields(doc)),
            [document, document].map(pickInsertOneRoundTripFields),
          );
        }
      });

      it('replaceOne should preserve every special character case', async () => {
        const pongoCollection =
          pongoDb.collection<SpecialCharacterWriteDocument>(
            'replaceOneSpecialCharacters',
          );

        for (const [
          index,
          testCase,
        ] of insertOneSpecialCharacterCases.entries()) {
          const document = cloneInsertOneSpecialCharacterDocument(
            testCase.document,
          );
          const insertResult = await pongoCollection.insertOne({
            name: `seed-${index}`,
            age: 0,
          } as SpecialCharacterWriteDocument);
          const insertedId = insertResult.insertedId;
          assert.ok(insertedId);

          await pongoCollection.replaceOne({ _id: insertedId }, document);

          const pongoDoc = await pongoCollection.findOne({
            _id: insertedId,
          });

          assert.ok(pongoDoc);
          assert.deepStrictEqual(
            pickInsertOneRoundTripFields(pongoDoc),
            pickInsertOneRoundTripFields(document),
          );
        }
      });

      it('replaceMany should preserve every special character case', async () => {
        const pongoCollection =
          pongoDb.collection<SpecialCharacterWriteDocument>(
            'replaceManySpecialCharacters',
          );
        const documents = insertOneSpecialCharacterCases.map(({ document }) =>
          cloneInsertOneSpecialCharacterDocument(document),
        );
        const seedResult = await pongoCollection.insertMany(
          documents.map((_, index) => ({
            name: `seed-${index}`,
            age: 0,
          })) as SpecialCharacterWriteDocument[],
        );
        const insertedIds = Object.values(seedResult.insertedIds);
        const replacements = documents.map((document, index) => ({
          ...document,
          _id: insertedIds[index]!,
        }));

        await pongoCollection.replaceMany(replacements);

        const pongoDocs = await Promise.all(
          insertedIds.map((_id) => pongoCollection.findOne({ _id })),
        );

        assert.deepStrictEqual(
          pongoDocs.map((doc) => pickInsertOneRoundTripFields(doc!)),
          documents.map(pickInsertOneRoundTripFields),
        );
      });
    });

    it('should insert many documents into both PostgreSQL and MongoDB', async () => {
      const pongoCollection = pongoDb.collection<User>('insertMany');
      const mongoCollection = mongoDb.collection<User>('shiminsertMany');
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];
      const pongoInsertResult = await pongoCollection.insertMany(docs);
      const mongoInsertResult = await mongoCollection.insertMany(docs);
      const pongoIds = Object.values(pongoInsertResult.insertedIds);
      const mongoIds = Object.values(mongoInsertResult.insertedIds);
      assert.equal(pongoInsertResult.insertedCount, docs.length);
      assert.equal(mongoInsertResult.insertedCount, docs.length);
      const pongoDocs = await pongoCollection.find({
        _id: { $in: pongoIds },
      });
      const mongoDocs = await mongoCollection
        .find({
          _id: { $in: mongoIds },
        })
        .toArray();
      assert.deepStrictEqual(
        pongoDocs.map((doc) => ({
          name: doc.name,
          age: doc.age,
        })),
        mongoDocs.map((doc) => ({
          name: doc.name,
          age: doc.age,
        })),
      );
    });
  });

  describe('Update Operations', () => {
    it('should update a document', async () => {
      const pongoCollection = pongoDb.collection<User>('updateOne');
      const mongoCollection = mongoDb.collection<User>('shimupdateOne');
      const doc = { name: 'Roger', age: 30 };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      const update = { $set: { age: 31 } };

      await pongoCollection.updateOne(
        { _id: pongoInsertResult.insertedId! },
        update,
      );
      await mongoCollection.updateOne(
        { _id: mongoInsertResult.insertedId },
        update,
      );

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.equal(mongoDoc?.age, 31);
      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
        },
        {
          name: mongoDoc!.name,
          age: mongoDoc!.age,
        },
      );
    });

    it('should NOT update a non-existing document', async () => {
      const pongoCollection = pongoDb.collection<User>('updateOne');
      const mongoCollection = mongoDb.collection<User>('shimupdateOne');
      const nonExistingId = 'non-existing';

      const update = { $set: { age: 31 } };

      const updateResult = await pongoCollection.updateOne(
        { _id: nonExistingId },
        update,
      );
      const shimUpdateResult = await mongoCollection.updateOne(
        { _id: nonExistingId },
        update,
      );

      assert(updateResult);
      assert(updateResult.successful === false);
      assert(updateResult.matchedCount === 0);
      assert(updateResult.modifiedCount === 0);
      assert(updateResult.nextExpectedVersion === 0n);

      assert(shimUpdateResult);
      assert(updateResult.matchedCount === 0);
      assert(updateResult.modifiedCount === 0);

      const pongoDoc = await pongoCollection.findOne({
        _id: nonExistingId,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: nonExistingId,
      });

      assert(pongoDoc === null);
      assert(mongoDoc === null);
    });

    it('should update a multiple properties in document', async () => {
      const pongoCollection = pongoDb.collection<User>('updateOneMultiple');
      const mongoCollection = mongoDb.collection<User>('shimupdateOneMultiple');
      const doc = { name: 'Roger', age: 30 };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      const update = { $set: { age: 31, tags: ['t', 'a', 'g'] } };

      await pongoCollection.updateOne(
        { _id: pongoInsertResult.insertedId! },
        update,
      );
      await mongoCollection.updateOne(
        { _id: mongoInsertResult.insertedId },
        update,
      );

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.equal(mongoDoc?.age, 31);
      assert.deepEqual(mongoDoc?.tags, ['t', 'a', 'g']);
      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
          tags: pongoDoc!.tags,
        },
        {
          name: mongoDoc!.name,
          age: mongoDoc!.age,
          tags: mongoDoc!.tags,
        },
      );
    });

    it('should update documents', async () => {
      const pongoCollection = pongoDb.collection<User>('updateMany');
      const mongoCollection = mongoDb.collection<User>('shimupdateMany');

      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      const pongoInsertResult = await pongoCollection.insertMany(docs);
      const mongoInsertResult = await mongoCollection.insertMany(docs);

      const pongoIds = Object.values(pongoInsertResult.insertedIds);
      const mongoIds = Object.values(mongoInsertResult.insertedIds);

      const update = { $set: { age: 31 } };

      const pongoUpdateResult = await pongoCollection.updateMany(
        { _id: { $in: pongoIds } },
        update,
      );
      const mongoUpdateResult = await mongoCollection.updateMany(
        { _id: { $in: mongoIds } },
        update,
      );

      assert.equal(3, pongoUpdateResult.modifiedCount);
      assert.equal(3, mongoUpdateResult.modifiedCount);

      const pongoDocs = await pongoCollection.find({
        _id: { $in: pongoIds },
      });
      const mongoDocs = await mongoCollection
        .find({
          _id: { $in: mongoIds },
        })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((doc) => ({
          name: doc.name,
          age: doc.age,
        })),
        mongoDocs.map((doc) => ({
          name: doc.name,
          age: doc.age,
        })),
      );
    });

    it('should update a document using $unset', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');
      const doc = { name: 'Roger', age: 30, address: { city: 'Wonderland' } };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      const { modifiedCount } = await pongoCollection.updateOne(
        { _id: pongoInsertResult.insertedId! },
        { $unset: { address: '' } },
      );
      assert.equal(modifiedCount, 1);
      await mongoCollection.updateOne(
        { _id: mongoInsertResult.insertedId },
        { $unset: { address: '' } },
      );

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
          address: undefined,
        },
        {
          name: mongoDoc!.name,
          age: mongoDoc!.age,
          address: undefined,
        },
      );
    });

    it('should update a document using $inc', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');
      const doc = { name: 'Roger', age: 30 };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      const update = { $inc: { age: 1 } };

      const { modifiedCount } = await pongoCollection.updateOne(
        { _id: pongoInsertResult.insertedId! },
        update,
      );
      assert.equal(modifiedCount, 1);
      await mongoCollection.updateOne(
        { _id: mongoInsertResult.insertedId },
        update,
      );

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: 31,
        },
        {
          name: mongoDoc!.name,
          age: 31,
        },
      );
    });

    it('should update a document using $push', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');
      const doc = { name: 'Roger', age: 30 };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      // Push to non existing
      let updateResult = await pongoCollection.updateOne(
        { _id: pongoInsertResult.insertedId! },
        //TODO: fix $push type definition to allow non-array
        { $push: { tags: 'tag1' as unknown as string[] } },
      );
      assert.equal(updateResult.modifiedCount, 1);
      await mongoCollection.updateOne(
        { _id: mongoInsertResult.insertedId },
        { $push: { tags: 'tag1' } },
      );

      // Push to existing
      updateResult = await pongoCollection.updateOne(
        { _id: pongoInsertResult.insertedId! },
        { $push: { tags: 'tag2' as unknown as string[] } },
      );
      assert.equal(updateResult.modifiedCount, 1);
      await mongoCollection.updateOne(
        { _id: mongoInsertResult.insertedId },
        { $push: { tags: 'tag2' } },
      );

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
          tags: ['tag1', 'tag2'],
        },
        {
          name: mongoDoc!.name,
          age: mongoDoc!.age,
          tags: ['tag1', 'tag2'],
        },
      );
    });
  });

  describe('Replace Operations', () => {
    it('should replace a document', async () => {
      const pongoCollection = pongoDb.collection<User>('updateOne');
      const mongoCollection = mongoDb.collection<User>('shimupdateOne');
      const doc = { name: 'Roger', age: 30 };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      const replacement = { name: 'Not Roger', age: 100, tags: ['tag2'] };

      await pongoCollection.replaceOne(
        { _id: pongoInsertResult.insertedId! },
        replacement,
      );
      await mongoCollection.replaceOne(
        { _id: mongoInsertResult.insertedId },
        replacement,
      );

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.strictEqual(mongoDoc?.name, replacement.name);
      assert.deepEqual(mongoDoc?.age, replacement.age);
      assert.deepEqual(mongoDoc?.tags, replacement.tags);
      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
          tags: pongoDoc!.tags,
        },
        {
          name: mongoDoc.name,
          age: mongoDoc.age,
          tags: mongoDoc.tags,
        },
      );
    });
  });

  describe('Aggregate Operations', () => {
    it('should join documents with $lookup', async () => {
      const pongoCustomers = pongoDb.collection<User>('aggregateCustomers');
      const pongoOrders = pongoDb.collection<Order>('aggregateOrders');
      const mongoCustomers = mongoDb.collection<User>('shimaggregateCustomers');
      const mongoOrders = mongoDb.collection<Order>('shimaggregateOrders');
      const customers = [
        { _id: 'c1', name: 'Anita', age: 25 },
        { _id: 'c2', name: 'Roger', age: 30 },
      ];
      const orders = [
        { _id: 'o1', customerId: 'c1', total: 10 },
        { _id: 'o2', customerId: 'c1', total: 5 },
      ];
      await pongoCustomers.insertMany(customers);
      await pongoOrders.insertMany(orders);
      await mongoCustomers.insertMany(customers);
      await mongoOrders.insertMany(orders);

      const pipeline = (from: string) => [
        { $match: { age: { $lt: 30 } } },
        {
          $lookup: {
            from,
            localField: '_id',
            foreignField: 'customerId',
            as: 'orders',
          },
        },
      ];
      const pongoResults = await pongoCustomers.aggregate(
        pipeline('aggregateOrders'),
      );
      const mongoResults = await mongoCustomers
        .aggregate(pipeline('shimaggregateOrders'))
        .toArray();

      assert.deepStrictEqual(mongoResults, pongoResults);
      assert.deepStrictEqual(
        pongoResults.map(({ _id, orders }) => [
          _id,
          (orders as Order[]).map(({ _id }) => _id).sort(),
        ]),
        [['c1', ['o1', 'o2']]],
      );
    });
  });

  describe('Delete Operations', () => {
    it('should delete a document from both PostgreSQL and MongoDB', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');
      const doc = { name: 'Cruella', age: 35 };

      const pongoInsertResult = await pongoCollection.insertOne(doc);
      const mongoInsertResult = await mongoCollection.insertOne(doc);

      const { deletedCount } = await pongoCollection.deleteOne({
        _id: pongoInsertResult.insertedId!,
      });
      assert.equal(deletedCount, 1);
      await mongoCollection.deleteOne({ _id: mongoInsertResult.insertedId });

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });
      const mongoDoc = await mongoCollection.findOne({
        _id: mongoInsertResult.insertedId,
      });

      assert.strictEqual(pongoDoc, null);
      assert.strictEqual(mongoDoc, null);
    });

    it('should delete documents', async () => {
      const pongoCollection = pongoDb.collection<User>('updateMany');
      const mongoCollection = mongoDb.collection<User>('shimupdateMany');

      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      const pongoInsertResult = await pongoCollection.insertMany(docs);
      const mongoInsertResult = await mongoCollection.insertMany(docs);

      const pongoIds = Object.values(pongoInsertResult.insertedIds);
      const mongoIds = Object.values(mongoInsertResult.insertedIds);

      const pongoDeleteResult = await pongoCollection.deleteMany({
        _id: { $in: pongoIds },
      });
      const mongoUpdateResult = await mongoCollection.deleteMany({
        _id: { $in: mongoIds },
      });

      assert.equal(3, pongoDeleteResult.deletedCount);
      assert.equal(3, mongoUpdateResult.deletedCount);

      const pongoDocs = await pongoCollection.find({
        _id: { $in: pongoIds },
      });
      const mongoDocs = await mongoCollection
        .find({
          _id: { $in: mongoIds },
        })
        .toArray();

      assert.equal(0, pongoDocs.length);
      assert.equal(0, mongoDocs.length);

      assert.deepStrictEqual(
        pongoDocs.map((doc) => ({
          name: doc.name,
          age: 31,
        })),
        mongoDocs.map((doc) => ({
          name: doc.name,
          age: 31,
        })),
      );
    });

    it('should delete documents in transaction', async () => {
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      await client.withSession((session) =>
        session.withTransaction(async () => {
          const pongoCollection = pongoDb.collection<User>('updateMany');

          const pongoInsertResult = await pongoCollection.insertMany(docs, {
            session,
          });
          const pongoIds = Object.values(pongoInsertResult.insertedIds);

          const pongoDeleteResult = await pongoCollection.deleteMany(
            {
              _id: { $in: pongoIds },
            },
            {
              session,
            },
          );

          assert.equal(3, pongoDeleteResult.deletedCount);

          const pongoDocs = await pongoCollection.find(
            {
              _id: { $in: pongoIds },
            },
            {
              session,
            },
          );
          assert.equal(0, pongoDocs.length);
        }),
      );
      await shim.withSession((session) =>
        session.withTransaction(async () => {
          const mongoCollection = mongoDb.collection<User>('updateMany');

          const mongoInsertResult = await mongoCollection.insertMany(docs, {
            session,
          });
          const mongoIds = Object.values(mongoInsertResult.insertedIds);

          const mongoUpdateResult = await mongoCollection.deleteMany(
            {
              _id: { $in: mongoIds },
            },
            {
              session,
            },
          );

          assert.equal(3, mongoUpdateResult.deletedCount);

          const mongoDocs = await mongoCollection
            .find(
              {
                _id: { $in: mongoIds },
              },
              {
                session,
              },
            )
            .toArray();

          assert.equal(0, mongoDocs.length);
        }),
      );
    });

    it('should find uncommitted documents by filter in transaction', async () => {
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      await client.withSession((session) =>
        session.withTransaction(async () => {
          const pongoCollection = pongoDb.collection<User>(
            'findByFilterInTransaction',
          );

          await pongoCollection.insertMany(docs, { session });

          const pongoDocs = await pongoCollection.find(
            { age: { $gte: 40 } },
            { session },
          );

          assert.equal(3, pongoDocs.length);
        }),
      );
    });

    it('should find uncommitted documents by ids in transaction skipping cache', async () => {
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      await client.withSession((session) =>
        session.withTransaction(async () => {
          const pongoCollection = pongoDb.collection<User>(
            'findByIdsInTransaction',
          );

          const pongoInsertResult = await pongoCollection.insertMany(docs, {
            session,
          });
          const pongoIds = Object.values(pongoInsertResult.insertedIds);

          const pongoDocs = await pongoCollection.find(
            { _id: { $in: pongoIds } },
            { session, skipCache: true },
          );

          assert.equal(3, pongoDocs.length);
        }),
      );
    });

    it('should count uncommitted documents in transaction', async () => {
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      await client.withSession((session) =>
        session.withTransaction(async () => {
          const pongoCollection =
            pongoDb.collection<User>('countInTransaction');

          await pongoCollection.insertMany(docs, { session });

          const count = await pongoCollection.countDocuments(
            { age: { $gte: 40 } },
            { session },
          );

          assert.equal(3, count);
        }),
      );
    });

    it('should handle uncommitted document in transaction', async () => {
      await client.withSession((session) =>
        session.withTransaction(async () => {
          const pongoCollection = pongoDb.collection<User>(
            'handleInTransaction',
          );

          const existingDoc: User = { name: 'David', age: 40 };
          const pongoInsertResult = await pongoCollection.insertOne(
            existingDoc,
            { session, skipCache: true },
          );

          const handle = (existing: User | null) => existing;

          const resultPongo = await pongoCollection.handle(
            pongoInsertResult.insertedId!,
            handle,
            { session },
          );

          assert(resultPongo.successful);
          assert.deepStrictEqual(resultPongo.document, {
            ...existingDoc,
            _id: pongoInsertResult.insertedId,
            _version: 1n,
          });
        }),
      );
    });

    it('should keep collection dropped in aborted transaction', async () => {
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];
      const pongoCollection = pongoDb.collection<User>(
        'dropInAbortedTransaction',
      );
      await pongoCollection.insertMany(docs);

      await client.withSession(async (session) => {
        session.startTransaction();

        await pongoCollection.drop({ session });

        await session.abortTransaction();
      });

      const count = await pongoCollection.countDocuments({
        age: { $gte: 40 },
      });

      assert.equal(3, count);
    });
  });

  describe('Sessions', () => {
    it('rolls back first writes that run in parallel', async () => {
      const users = pongoDb.collection<User>('parallelSessionUsers');
      const orders = pongoDb.collection<Order>('parallelSessionOrders');
      await users.createCollection();
      await orders.createCollection();

      await client.withSession(async (session) => {
        session.startTransaction();
        await Promise.all([
          users.insertOne({ name: 'Anita', age: 25 }, { session }),
          orders.insertOne(
            { _id: uuid(), customerId: 'anita', total: 10 },
            { session },
          ),
        ]);
        await session.abortTransaction();
      });

      assert.deepStrictEqual(await users.find({}), []);
      assert.deepStrictEqual(await orders.find({}), []);
    });

    it('throws the error that made its transaction fail to commit', async () => {
      const users = pongoDb.collection<User>('failedCommitUsers');
      await users.createCollection();

      await assert.rejects(
        client.withSession((session) =>
          session.withTransaction(async () => {
            await users.insertOne({ name: 'Anita', age: 25 }, { session });
            await users.sql
              .query(SQL`SELECT 1 / 0`, { session })
              .catch(() => {});
          }),
        ),
        InvalidOperationError,
      );

      assert.deepStrictEqual(await users.find({}), []);
    });
  });

  describe('Statement timeouts', () => {
    let pgClient: pg.Client;
    let timeoutClient: PongoClient;

    const sleep = SQL`pg_sleep(0.05) IS NOT NULL`;
    const transactionOptions = {
      timeoutMS: 10,
    };

    const users = () =>
      timeoutClient.db(dbName).collection<User>('statementTimeouts');

    const assertSleepingFindSucceeds = async () => {
      const found = await users().find(sleep);
      assert.equal(found.length, 1);
    };

    beforeAll(async () => {
      pgClient = new pg.Client({ connectionString: postgresConnectionString });
      await pgClient.connect();
      timeoutClient = pongoClient({
        driver: pongoDriver,
        connectionString: postgresConnectionString,
        connectionOptions: { client: pgClient },
      });
      await users().insertOne({ name: 'Anita', age: 25 });
    });

    afterAll(async () => {
      await timeoutClient.close();
      await pgClient.end();
    });

    it('cancels a find exceeding timeoutMS', async () => {
      await assert.rejects(
        () => users().find(sleep, { timeoutMS: 10 }),
        isQueryCanceledError,
      );

      await assertSleepingFindSucceeds();
    });

    it('cancels a find exceeding timeoutMS in a transaction', async () => {
      await timeoutClient.withSession(async (session) => {
        session.startTransaction();

        await assert.rejects(
          () => users().find(sleep, { session, timeoutMS: 10 }),
          isQueryCanceledError,
        );

        await session.abortTransaction();
      });

      await assertSleepingFindSucceeds();
    });

    it('rejects an operation with an already aborted signal without running it', async () => {
      const controller = new AbortController();
      const reason = new Error('Cancelled by caller');
      controller.abort(reason);

      await assert.rejects(
        () =>
          users().insertOne(
            { name: 'Aborted', age: 99 },
            { abort: { signal: controller.signal } },
          ),
        (error) => error === reason,
      );

      assert.equal(await users().countDocuments({ name: 'Aborted' }), 0);
    });

    it('cancels a find exceeding timeoutMS of a started transaction', async () => {
      await timeoutClient.withSession(async (session) => {
        session.startTransaction(transactionOptions);

        await assert.rejects(
          () => users().find(sleep, { session }),
          isQueryCanceledError,
        );

        await session.abortTransaction();
      });

      await assertSleepingFindSucceeds();
    });

    it('runs a find whose timeoutMS is longer than the timeoutMS of a started transaction', async () => {
      await timeoutClient.withSession(async (session) => {
        session.startTransaction(transactionOptions);

        const found = await users().find(sleep, { session, timeoutMS: 1000 });
        assert.equal(found.length, 1);

        await session.commitTransaction();
      });

      await assertSleepingFindSucceeds();
    });

    it('cancels a find exceeding timeoutMS of withTransaction', async () => {
      await assert.rejects(
        () =>
          timeoutClient.withSession((session) =>
            session.withTransaction(
              () => users().find(sleep, { session }),
              transactionOptions,
            ),
          ),
        isQueryCanceledError,
      );

      await assertSleepingFindSucceeds();
    });

    it('runs a find whose timeoutMS is longer than the timeoutMS of withTransaction', async () => {
      const found = await timeoutClient.withSession((session) =>
        session.withTransaction(
          () => users().find(sleep, { session, timeoutMS: 1000 }),
          transactionOptions,
        ),
      );
      assert.equal(found.length, 1);

      await assertSleepingFindSucceeds();
    });

    it('cancels a find exceeding timeoutMS of the defaultTransactionOptions passed to startSession', async () => {
      const session = timeoutClient.startSession({
        defaultTransactionOptions: transactionOptions,
      });
      session.startTransaction();

      await assert.rejects(
        () => users().find(sleep, { session }),
        isQueryCanceledError,
      );

      await session.abortTransaction();
      await session.endSession();

      await assertSleepingFindSucceeds();
    });

    it('cancels a find exceeding timeoutMS of the defaultTransactionOptions passed to withSession', async () => {
      await assert.rejects(
        () =>
          timeoutClient.withSession(
            { defaultTransactionOptions: transactionOptions },
            (session) =>
              session.withTransaction(() => users().find(sleep, { session })),
          ),
        isQueryCanceledError,
      );

      await assertSleepingFindSucceeds();
    });

    it('cancels a find exceeding defaultTimeoutMS passed to startSession', async () => {
      const session = timeoutClient.startSession({ defaultTimeoutMS: 10 });

      await assert.rejects(
        () => users().find(sleep, { session }),
        isQueryCanceledError,
      );

      await session.endSession();

      await assertSleepingFindSucceeds();
    });

    it('cancels a find exceeding defaultTimeoutMS passed to withSession in a transaction', async () => {
      await assert.rejects(
        () =>
          timeoutClient.withSession({ defaultTimeoutMS: 10 }, (session) =>
            session.withTransaction(() => users().find(sleep, { session })),
          ),
        isQueryCanceledError,
      );

      await assertSleepingFindSucceeds();
    });

    describe('through the Mongo shim', () => {
      const shimUsers = () => mongoDb.collection<User>('shimStatementTimeouts');
      const shimSleep = sleep as unknown as Filter<User>;

      const assertShimSleepingFindSucceeds = async () => {
        const found = await shimUsers().find(shimSleep).toArray();
        assert.equal(found.length, 1);
      };

      beforeAll(async () => {
        await shimUsers().insertOne({ name: 'Anita', age: 25 });
      });

      it('cancels a find exceeding timeoutMS', async () => {
        await assert.rejects(
          () => shimUsers().find(shimSleep, { timeoutMS: 10 }).toArray(),
          isQueryCanceledError,
        );

        await assertShimSleepingFindSucceeds();
      });

      it('rejects an operation with an already aborted signal', async () => {
        const controller = new AbortController();
        const reason = new Error('Cancelled by caller');
        controller.abort(reason);

        await assert.rejects(
          () =>
            shimUsers().findOne(
              { name: 'Anita' },
              { signal: controller.signal },
            ),
          (error) => error === reason,
        );
      });

      it('cancels a find exceeding defaultTimeoutMS passed to withSession in a transaction', async () => {
        await assert.rejects(
          () =>
            shim.withSession({ defaultTimeoutMS: 10 }, (session) =>
              session.withTransaction(() =>
                shimUsers().find(shimSleep, { session }).toArray(),
              ),
            ),
          isQueryCanceledError,
        );

        await assertShimSleepingFindSucceeds();
      });

      it('cancels a find exceeding defaultTimeoutMS passed to withSession', async () => {
        await assert.rejects(
          () =>
            shim.withSession({ defaultTimeoutMS: 10 }, (session) =>
              shimUsers().find(shimSleep, { session }).toArray(),
            ),
          isQueryCanceledError,
        );

        await assertShimSleepingFindSucceeds();
      });
    });
  });

  describe('Find Operations', () => {
    it('should find documents with a filter', async () => {
      const pongoCollection = pongoDb.collection<User>('findWithFilter');
      const mongoCollection = mongoDb.collection<User>('shimfindWithFilter');
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({ age: { $gte: 45 } });
      const mongoDocs = await mongoCollection
        .find({ age: { $gte: 45 } })
        .toArray();

      assert.strictEqual(pongoDocs.length, 2);

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age })),
      );
    });

    it('should find documents with a top-level $or filter', async () => {
      const pongoCollection = pongoDb.collection<User>('findWithTopLevelOr');
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithTopLevelOr',
      );
      const docs = [
        { name: 'David', age: 40 },
        { name: 'Eve', age: 45 },
        { name: 'Frank', age: 50 },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        $or: [{ age: 40 }, { age: 50 }],
      });
      const mongoDocs = await mongoCollection
        .find({
          $or: [{ age: 40 }, { age: 50 }],
        })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age })),
      );
    });

    it('should find documents with nested $and and $or filters', async () => {
      const pongoCollection = pongoDb.collection<User>(
        'findWithNestedLogicalOperators',
      );
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithNestedLogicalOperators',
      );
      const docs = [
        { name: 'Anita', age: 25 },
        { name: 'Roger', age: 30 },
        { name: 'Cruella', age: 35 },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        $and: [{ age: { $gte: 30 } }, { $or: [{ name: 'Roger' }] }],
      });
      const mongoDocs = await mongoCollection
        .find({
          $and: [{ age: { $gte: 30 } }, { $or: [{ name: 'Roger' }] }],
        })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age })),
      );
    });

    it('should find documents with a top-level $nor filter', async () => {
      const pongoCollection = pongoDb.collection<User>('findWithTopLevelNor');
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithTopLevelNor',
      );
      const docs = [
        { name: 'Anita', age: 25 },
        { name: 'Roger', age: 30 },
        { name: 'Cruella', age: 35 },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        $nor: [{ age: 25 }, { age: 35 }],
      });
      const mongoDocs = await mongoCollection
        .find({
          $nor: [{ age: 25 }, { age: 35 }],
        })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age })),
      );
    });

    it('should find one document with a filter', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');
      const doc = { name: 'Grace', age: 55 };

      await pongoCollection.insertOne(doc);
      await mongoCollection.insertOne(doc);

      const pongoDoc = await pongoCollection.findOne({ name: 'Grace' });
      const mongoDoc = await mongoCollection.findOne({ name: 'Grace' });

      assert.deepStrictEqual(
        {
          name: pongoDoc!.name,
          age: pongoDoc!.age,
        },
        {
          name: mongoDoc!.name,
          age: mongoDoc!.age,
        },
      );
    });

    void it.skip('should find documents with a nested property filter', async () => {
      const pongoCollection = pongoDb.collection<User>(
        'findWithNestedProperty',
      );
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithNestedProperty',
      );

      const docs = [
        {
          name: 'David',
          age: 40,
          address: { city: 'Dreamland', zip: '12345' },
        },
        { name: 'Eve', age: 45, address: { city: 'Wonderland', zip: '67890' } },
        {
          name: 'Frank',
          age: 50,
          address: { city: 'Nightmare', zip: '54321' },
        },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        // TODO: fix filter typing
        //'address.city': 'Wonderland',
      });
      const mongoDocs = await mongoCollection
        .find({ 'address.city': 'Wonderland' })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
        mongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
      );
    });

    void it.skip('should find documents with multiple nested property filters', async () => {
      const pongoCollection = pongoDb.collection<User>(
        'findWithMultipleNestedProperties',
      );
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithMultipleNestedProperties',
      );

      const docs = [
        {
          name: 'Anita',
          age: 25,
          address: { city: 'Wonderland', street: 'Main St' },
        },
        {
          name: 'Roger',
          age: 30,
          address: { city: 'Wonderland', street: 'Elm St' },
        },
        {
          name: 'Cruella',
          age: 35,
          address: { city: 'Dreamland', street: 'Oak St' },
        },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        // TODO: fix filter typing
        //'address.city': 'Wonderland',
        //'address.street': 'Elm St',
      });
      const mongoDocs = await mongoCollection
        .find({ 'address.city': 'Wonderland', 'address.street': 'Elm St' })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
        mongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
      );
    });

    it('should find documents with multiple nested property object filters', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');

      const docs = [
        {
          name: 'Anita',
          age: 25,
          address: { city: 'Wonderland', street: 'Main St' },
        },
        {
          name: 'Roger',
          age: 30,
          address: { city: 'Wonderland', street: 'Elm St' },
        },
        {
          name: 'Cruella',
          age: 35,
          address: { city: 'Dreamland', street: 'Oak St' },
        },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      //const pongoDocs: User[] = [];
      const pongoDocs = await pongoCollection.find({
        address: { city: 'Wonderland', street: 'Elm St' },
      });
      const mongoDocs = await mongoCollection
        .find({ address: { city: 'Wonderland', street: 'Elm St' } })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
        mongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
      );
    });

    it('should find documents with an array filter', async () => {
      const pongoCollection = pongoDb.collection<User>('findWithArrayFilter');
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithArrayFilter',
      );

      const docs = [
        { name: 'Anita', age: 25, tags: ['tag1', 'tag2'] },
        { name: 'Roger', age: 30, tags: ['tag2', 'tag3'] },
        { name: 'Cruella', age: 35, tags: ['tag1', 'tag3'] },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        tags: 'tag1',
      });
      const mongoDocs = await mongoCollection.find({ tags: 'tag1' }).toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age, tags: d.tags })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age, tags: d.tags })),
      );
    });

    it('should find documents with multiple array filters', async () => {
      const pongoCollection = pongoDb.collection<User>(
        'findWithMultipleArrayFilters',
      );
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithMultipleArrayFilters',
      );

      const docs = [
        { name: 'Anita', age: 25, tags: ['tag1', 'tag2'] },
        { name: 'Roger', age: 30, tags: ['tag2', 'tag3'] },
        { name: 'Cruella', age: 35, tags: ['tag1', 'tag3'] },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        tags: { $all: ['tag1', 'tag2'] },
      });
      const mongoDocs = await mongoCollection
        .find({ tags: { $all: ['tag1', 'tag2'] } })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age, tags: d.tags })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age, tags: d.tags })),
      );
    });

    void it.skip('should find documents with an array element match filter', async () => {
      const pongoCollection = pongoDb.collection<User>('testCollection');
      const mongoCollection = mongoDb.collection<User>('shimtestCollection');

      const docs = [
        { name: 'Anita', age: 25, tags: ['tag1', 'tag2'] },
        { name: 'Roger', age: 30, tags: ['tag2', 'tag3'] },
        { name: 'Cruella', age: 35, tags: ['tag1', 'tag3'] },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        tags: { $elemMatch: { $eq: 'tag1' } },
      });
      const mongoDocs = await mongoCollection
        .find({ tags: { $elemMatch: { $eq: 'tag1' } } })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({ name: d.name, age: d.age, tags: d.tags })),
        mongoDocs.map((d) => ({ name: d.name, age: d.age, tags: d.tags })),
      );
    });

    void it.skip('should find documents with a nested array element match filter', async () => {
      const pongoCollection = pongoDb.collection<User>(
        'findWithElemMatchFilter',
      );
      const mongoCollection = mongoDb.collection<User>(
        'shimfindWithElemMatchFilter',
      );

      const docs = [
        {
          name: 'Anita',
          age: 25,
          address: {
            city: 'Wonderland',
            zip: '12345',
            history: [{ street: 'Main St' }, { street: 'Elm St' }],
          },
        },
        {
          name: 'Roger',
          age: 30,
          address: {
            city: 'Wonderland',
            zip: '67890',
            history: [{ street: 'Main St' }, { street: 'Oak St' }],
          },
        },
        {
          name: 'Cruella',
          age: 35,
          address: {
            city: 'Dreamland',
            zip: '54321',
            history: [{ street: 'Elm St' }],
          },
        },
      ];

      await pongoCollection.insertOne(docs[0]!);
      await pongoCollection.insertOne(docs[1]!);
      await pongoCollection.insertOne(docs[2]!);

      await mongoCollection.insertOne(docs[0]!);
      await mongoCollection.insertOne(docs[1]!);
      await mongoCollection.insertOne(docs[2]!);

      const pongoDocs = await pongoCollection.find({
        // TODO: fix filter typing
        //'address.history': { $elemMatch: { street: 'Elm St' } },
      });
      const mongoDocs = await mongoCollection
        .find({ 'address.history': { $elemMatch: { street: 'Elm St' } } })
        .toArray();

      assert.deepStrictEqual(
        pongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
        mongoDocs.map((d) => ({
          name: d.name,
          age: d.age,
          address: d.address,
        })),
      );
    });
  });

  describe('Handle Operations', () => {
    it(`should pass null to handle if document doesn't exist`, async () => {
      const pongoCollection = pongoDb.collection<User>('handleCollection');
      const nonExistingId = uuid() as unknown as ObjectId;

      const newDoc: User = { name: 'John', age: 25 };

      let wasHandled = false;

      const handle = (existing: User | null) => {
        wasHandled = true;
        assert.equal(existing, null);
        return newDoc;
      };

      await pongoCollection.handle(nonExistingId, handle);

      assert.ok(wasHandled);
    });

    it('should insert a new document if it does not exist', async () => {
      const pongoCollection = pongoDb.collection<User>('handleCollection');
      const nonExistingId = uuid() as unknown as ObjectId;

      const newDoc: User = { name: 'John', age: 25 };

      const handle = (_existing: User | null) => newDoc;

      const resultPongo = await pongoCollection.handle(nonExistingId, handle);
      assert(resultPongo.successful);
      assert.deepStrictEqual(resultPongo.document, {
        ...newDoc,
        _id: nonExistingId,
        _version: 1n,
      });

      const pongoDoc = await pongoCollection.findOne({
        _id: nonExistingId,
      });

      assert.deepStrictEqual(pongoDoc, {
        ...newDoc,
        _id: nonExistingId,
        _version: 1n,
      });
    });

    it('should replace an existing document', async () => {
      const pongoCollection = pongoDb.collection<User>('handleCollection');

      const existingDoc: User = { name: 'John', age: 25 };
      const updatedDoc: User = { name: 'John', age: 30 };

      const pongoInsertResult = await pongoCollection.insertOne(existingDoc);

      const handle = (_existing: User | null) => updatedDoc;

      const resultPongo = await pongoCollection.handle(
        pongoInsertResult.insertedId!,
        handle,
      );

      assert(resultPongo.successful);
      assert.deepStrictEqual(resultPongo.document, {
        ...updatedDoc,
        _id: pongoInsertResult.insertedId!,
        _version: 2n,
      });

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });

      assert.deepStrictEqual(pongoDoc, {
        ...updatedDoc,
        _id: pongoInsertResult.insertedId,
        _version: 2n,
      });
    });

    it('should delete an existing document if the handler returns null', async () => {
      const pongoCollection = pongoDb.collection<User>('handleCollection');

      const existingDoc: User = { name: 'John', age: 25 };

      const pongoInsertResult = await pongoCollection.insertOne(existingDoc);

      const handle = (_existing: User | null) => null;

      const resultPongo = await pongoCollection.handle(
        pongoInsertResult.insertedId!,
        handle,
      );
      assert(resultPongo.successful);

      assert.strictEqual(resultPongo.document, null);

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });

      assert.strictEqual(pongoDoc, null);
    });

    it('should do nothing if the handler returns the existing document unchanged', async () => {
      const pongoCollection = pongoDb.collection<User>('handleCollection');

      const existingDoc: User = { name: 'John', age: 25 };

      const pongoInsertResult = await pongoCollection.insertOne(existingDoc);

      const handle = (existing: User | null) => existing;

      const resultPongo = await pongoCollection.handle(
        pongoInsertResult.insertedId!,
        handle,
      );

      assert(resultPongo.successful);
      assert.deepStrictEqual(resultPongo.document, {
        ...existingDoc,
        _id: pongoInsertResult.insertedId,
        _version: 1n,
      });

      const pongoDoc = await pongoCollection.findOne({
        _id: pongoInsertResult.insertedId!,
      });

      assert.deepStrictEqual(pongoDoc, {
        ...existingDoc,
        _id: pongoInsertResult.insertedId,
        _version: 1n,
      });
    });
  });

  it('should make the change if the handler returns the existing document changed', async () => {
    const pongoCollection = pongoDb.collection<User>('handleCollection');

    const existingDoc: User = { name: 'John', age: 25 };

    const pongoInsertResult = await pongoCollection.insertOne(existingDoc);

    const handle = (existing: User | null) => {
      if (existing) existing.name = 'New';
      return existing;
    };

    const resultPongo = await pongoCollection.handle(
      pongoInsertResult.insertedId!,
      handle,
    );

    assert(resultPongo.successful);
    assert.deepStrictEqual(resultPongo.document, {
      ...existingDoc,
      _id: pongoInsertResult.insertedId,
      name: 'New',
      _version: 2n,
    });

    const pongoDoc = await pongoCollection.findOne({
      _id: pongoInsertResult.insertedId!,
    });

    assert.deepStrictEqual(pongoDoc, {
      ...existingDoc,
      _id: pongoInsertResult.insertedId,
      name: 'New',
      _version: 2n,
    });
  });

  describe('Batch Handle Operations', () => {
    it('should pass null to handle for non-existing documents', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');
      const nonExistingId = uuid();

      let receivedDoc: User | null = undefined as unknown as User | null;
      await collection.handle([nonExistingId], (existing) => {
        receivedDoc = existing;
        return null;
      });

      assert.strictEqual(receivedDoc, null);
    });

    it('should insert new documents for non-existing ids', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');
      const id1 = uuid();
      const id2 = uuid();

      const results = await collection.handle([id1, id2], (_existing) => ({
        name: 'Batch User',
        age: 10,
      }));

      assert(results.every((r) => r.successful));

      const doc1 = await collection.findOne({ _id: id1 });
      const doc2 = await collection.findOne({ _id: id2 });

      assert.strictEqual(doc1?.name, 'Batch User');
      assert.strictEqual(doc2?.name, 'Batch User');
    });

    it('should replace existing documents', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');

      const doc: User = { name: 'Original', age: 1 };
      const insertResult = await collection.insertOne(doc);
      const id = insertResult.insertedId!;

      const results = await collection.handle([id], (existing) =>
        existing ? { ...existing, age: 99 } : null,
      );

      assert(results[0]?.successful);

      const updated = await collection.findOne({ _id: id });
      assert.strictEqual(updated?.age, 99);
      assert.strictEqual(updated?._version, 2n);
    });

    it('should delete existing documents when handler returns null', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');

      const doc1: User = { name: 'ToDelete1', age: 1 };
      const doc2: User = { name: 'ToDelete2', age: 2 };
      const r1 = await collection.insertOne(doc1);
      const r2 = await collection.insertOne(doc2);

      const results = await collection.handle(
        [r1.insertedId!, r2.insertedId!],
        () => null,
      );

      assert(results.every((r) => r.successful));
      assert(results.every((r) => r.document === null));

      assert.strictEqual(
        await collection.findOne({ _id: r1.insertedId! }),
        null,
      );
      assert.strictEqual(
        await collection.findOne({ _id: r2.insertedId! }),
        null,
      );
    });

    it('should do nothing for unchanged documents', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');

      const doc: User = { name: 'Unchanged', age: 5 };
      const insertResult = await collection.insertOne(doc);
      const id = insertResult.insertedId!;

      const results = await collection.handle([id], (existing) => existing);

      assert(results[0]?.successful);

      const found = await collection.findOne({ _id: id });
      assert.strictEqual(found?._version, 1n);
    });

    it('should preserve result order matching input id order', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');

      const ids = [uuid(), uuid(), uuid()];

      const results = await collection.handle(ids, (_existing) => ({
        name: 'Ordered',
        age: 0,
      }));

      assert.strictEqual(results.length, 3);
      for (let i = 0; i < ids.length; i++) {
        assert.strictEqual(results[i]?.document?._id, ids[i]);
      }
    });

    it('should make changes when handler modifies existing documents', async () => {
      const collection = pongoDb.collection<User>('batchHandleCollection');

      const doc: User = { name: 'Mutable', age: 10 };
      const insertResult = await collection.insertOne(doc);
      const id = insertResult.insertedId!;

      const results = await collection.handle([id], (existing) => {
        if (!existing) return null;
        return { ...existing, name: 'Modified', age: existing.age * 2 };
      });

      assert(results[0]?.successful);
      assert.strictEqual(results[0]?.document?.name, 'Modified');
      assert.strictEqual(results[0]?.document?.age, 20);

      const persisted = await collection.findOne({ _id: id });
      assert.strictEqual(persisted?.name, 'Modified');
      assert.strictEqual(persisted?.age, 20);
      assert.strictEqual(persisted?._version, 2n);
    });
  });

  describe('Count result types', () => {
    it('preserves database count types in native operations', async () => {
      const users = pongoDb.collection<User>('nativeCountTypes');

      assert.strictEqual(await users.countDocuments(), 0n);

      const inserted = await users.insertMany([{ name: 'John', age: 25 }]);
      assert.strictEqual(inserted.insertedCount, 1);

      assert.strictEqual(await users.countDocuments(), 1n);
      assert.strictEqual(await users.countDocuments({ age: 25 }), 1n);
      assert.strictEqual(await users.countDocuments({ age: 99 }), 0n);

      const updated = await users.updateOne(
        { name: 'John' },
        { $set: { age: 26 } },
      );
      assert.strictEqual(updated.matchedCount, 1n);
      assert.strictEqual(updated.modifiedCount, 1n);

      const replaced = await users.replaceOne(
        { name: 'John' },
        { name: 'Jane', age: 27 },
      );
      assert.strictEqual(replaced.matchedCount, 1n);
      assert.strictEqual(replaced.modifiedCount, 1n);

      const updatedMany = await users.updateMany(
        { name: 'Jane' },
        { $set: { age: 28 } },
      );
      assert.strictEqual(updatedMany.matchedCount, 1);
      assert.strictEqual(updatedMany.modifiedCount, 1);

      const deleted = await users.deleteOne({ name: 'Jane' });
      assert.strictEqual(deleted.matchedCount, 1n);
      assert.strictEqual(deleted.deletedCount, 1n);

      const deletedMany = await users.deleteMany({ name: 'Jane' });
      assert.strictEqual(deletedMany.deletedCount, 0);
    });

    it('returns numeric counts through the MongoDB shim', async () => {
      const users = mongoDb.collection<User>('shimCountTypes');

      assert.strictEqual(await users.countDocuments(), 0);

      await users.insertOne({ name: 'John', age: 25 });

      assert.strictEqual(await users.countDocuments(), 1);
      assert.strictEqual(await users.countDocuments({ age: 25 }), 1);
      assert.strictEqual(await users.countDocuments({ age: 99 }), 0);
      assert.strictEqual(await users.estimatedDocumentCount(), 1);
      assert.strictEqual(await users.count({ age: 25 }), 1);

      const updated = await users.updateOne(
        { name: 'John' },
        { $set: { age: 26 } },
      );
      assert.strictEqual(updated.matchedCount, 1);
      assert.strictEqual(updated.modifiedCount, 1);

      const replaced = await users.replaceOne(
        { name: 'John' },
        { name: 'Jane', age: 27 },
      );
      assert.strictEqual(replaced.matchedCount, 1);
      assert.strictEqual(replaced.modifiedCount, 1);

      const deleted = await users.deleteOne({ name: 'Jane' });
      assert.strictEqual(deleted.deletedCount, 1);
    });
  });

  describe('No filter', () => {
    it('should filter and count without filter specified', async () => {
      const pongoCollection = pongoDb.collection<User>('nofilter');

      const newDoc: User = { name: 'John', age: 25 };
      await pongoCollection.insertOne(newDoc);

      const user = await pongoCollection.findOne();

      assert.ok(user);

      const count = await pongoCollection.countDocuments();
      assert.ok(count >= 1);
    });
  });

  describe('Pongo Schema', () => {
    const schema = pongoSchema.client({
      database: pongoSchema.db({
        collections: {
          users: pongoSchema.collection<User>('users'),
        },
      }),
    });

    it('should access typed collection and perform operation', async () => {
      const typedClient = pongoClient({
        driver: pongoDriver,
        connectionString: postgresConnectionString,
        schema: { definition: schema },
      });
      try {
        const users = typedClient.database.users;

        const _id = new Date().toISOString();
        const doc: User = {
          _id,
          name: 'Anita',
          age: 25,
        };
        const pongoInsertResult = await users.insertOne(doc);
        assert(pongoInsertResult.insertedId);

        const pongoDoc = await users.findOne({
          _id: pongoInsertResult.insertedId,
        });
        assert.ok(pongoDoc);
      } finally {
        await typedClient.close();
      }
    });

    it('should access collection by name and perform operation', async () => {
      const typedClient = pongoClient({
        driver: pongoDriver,
        connectionString: postgresConnectionString,
        schema: { definition: schema },
      });
      try {
        const users = typedClient.database.collection<User>('users');

        const _id = new Date().toISOString();
        const doc: User = {
          _id,
          name: 'Anita',
          age: 25,
        };
        const pongoInsertResult = await users.insertOne(doc);
        assert(pongoInsertResult.insertedId);

        const pongoDoc = await users.findOne({
          _id: pongoInsertResult.insertedId,
        });
        assert.ok(pongoDoc);
      } finally {
        await typedClient.close();
      }
    });
  });

  describe('Serialization', () => {
    it('should serialize and deserialize Date objects with custom serialization settings', async () => {
      const client = pongoClient({
        driver: pongoDriver,
        connectionString: postgresConnectionString,
        serialization: { options: { parseDates: true } },
      });
      try {
        const db = client.db(dbName);
        const collection = db.collection<User>('serialization_date_test');

        const originalDoc: User = {
          name: 'Date Test',
          age: 40,
          date: new Date('2024-05-01T10:00:00.000Z'),
        };

        const insertResult = await collection.insertOne(originalDoc);
        assert.ok(insertResult.successful);

        const fetchedDoc = await collection.findOne({
          _id: insertResult.insertedId!,
        });
        assert.ok(fetchedDoc);
        assert.ok(fetchedDoc.date);

        assert.strictEqual(
          fetchedDoc.date?.getTime(),
          originalDoc.date?.getTime(),
        );
      } finally {
        await client.close();
      }
    });

    it('should NOT deserialize Date objects with default settings', async () => {
      const collection = pongoDb.collection<User>('serialization_date_test');

      const originalDoc: User = {
        name: 'Date Test',
        age: 40,
        date: new Date('2024-05-01T10:00:00.000Z'),
      };

      const insertResult = await collection.insertOne(originalDoc);
      assert.ok(insertResult.successful);

      const fetchedDoc = await collection.findOne(
        { _id: insertResult.insertedId! },
        { skipCache: true },
      );
      assert.ok(fetchedDoc);
      assert.ok(fetchedDoc.date);

      assert.strictEqual(fetchedDoc.date, '2024-05-01T10:00:00.000Z');
    });

    it('should serialize and deserialize bigint objects with custom serialization settings', async () => {
      const client = pongoClient({
        driver: pongoDriver,
        connectionString: postgresConnectionString,
        serialization: { options: { parseBigInts: true } },
      });
      try {
        const db = client.db(dbName);
        const collection = db.collection<User>('serialization_bigint_test');

        const originalDoc: User = {
          name: 'BigInt Test',
          age: 40,
          bigInt: 12345678901234567890n,
        };

        const insertResult = await collection.insertOne(originalDoc);
        assert.ok(insertResult.successful);

        const fetchedDoc = await collection.findOne({
          _id: insertResult.insertedId!,
        });
        assert.ok(fetchedDoc);
        assert.ok(fetchedDoc.bigInt);
        assert.strictEqual(fetchedDoc.bigInt, originalDoc.bigInt);
      } finally {
        await client.close();
      }
    });

    it('should NOT deserialize bigint objects with default settings', async () => {
      const collection = pongoDb.collection<User>('serialization_bigint_test');

      const originalDoc: User = {
        name: 'BigInt Test',
        age: 40,
        bigInt: 12345678901234567890n,
      };

      const insertResult = await collection.insertOne(originalDoc);
      assert.ok(insertResult.successful);

      const fetchedDoc = await collection.findOne(
        { _id: insertResult.insertedId! },
        { skipCache: true },
      );
      assert.ok(fetchedDoc);
      assert.ok(fetchedDoc.bigInt);
      assert.strictEqual(fetchedDoc.bigInt, '12345678901234567890');
    });
  });

  describe('Upcast/Downcast versioning', () => {
    type UserDocV1 = {
      name: string;
      createdAt: string;
      lastLogin: string;
    };

    type UserDocV2 = {
      profile: {
        name: string;
      };
      timestamps: {
        createdAt: Date;
        lastLogin: Date;
      };
    };

    type StoredPayload = UserDocV1 & UserDocV2;

    const upcast = (doc: StoredPayload): UserDocV2 => ({
      profile: doc.profile ?? { name: doc.name },
      timestamps: {
        createdAt: new Date(doc.timestamps?.createdAt ?? doc.createdAt),
        lastLogin: new Date(doc.timestamps?.lastLogin ?? doc.lastLogin),
      },
    });

    const downcast = (doc: UserDocV2): StoredPayload => ({
      name: doc.profile.name,
      createdAt: doc.timestamps.createdAt.toISOString(),
      lastLogin: doc.timestamps.lastLogin.toISOString(),
      profile: doc.profile,
      timestamps: doc.timestamps,
    });

    it('should downcast V2 to V1 when storing and upcast to V2 when reading', async () => {
      const collection = pongoDb.collection<UserDocV2, StoredPayload>(
        'versioning_downcast_upcast',
        {
          schema: { versioning: { upcast, downcast } },
        },
      );

      const v2Doc: UserDocV2 = {
        profile: { name: 'Alice' },
        timestamps: {
          createdAt: new Date('2024-01-15T10:30:00.000Z'),
          lastLogin: new Date('2024-06-20T14:45:00.000Z'),
        },
      };

      const insertResult = await collection.insertOne(v2Doc);
      assert.ok(insertResult.successful);

      const rawRows = await pongoDb.sql.query<{ data: UserDocV1 }>(
        SQL`SELECT data FROM "versioning_downcast_upcast" WHERE _id = ${insertResult.insertedId}`,
      );
      const { _id, _version, ...storedData } = rawRows[0]!
        .data as StoredPayload & { _id: string; _version: string };

      assert.deepEqual(storedData, {
        name: 'Alice',
        createdAt: '2024-01-15T10:30:00.000Z',
        lastLogin: '2024-06-20T14:45:00.000Z',
        profile: { name: 'Alice' },
        timestamps: {
          createdAt: '2024-01-15T10:30:00.000Z',
          lastLogin: '2024-06-20T14:45:00.000Z',
        },
      });

      const {
        _id: _ignored,
        _version: _ignored2,
        ...doc
      } = (await collection.findOne({
        _id: insertResult.insertedId!,
      })) as UserDocV2 & { _id: string; _version: bigint };

      assert.deepEqual(doc, v2Doc);
    });

    it('should handle insertMany with downcast', async () => {
      const collection = pongoDb.collection<UserDocV2, StoredPayload>(
        'versioning_insertMany',
        {
          schema: { versioning: { upcast, downcast } },
        },
      );

      const docs: UserDocV2[] = [
        {
          profile: { name: 'Charlie' },
          timestamps: {
            createdAt: new Date('2024-03-01T09:00:00.000Z'),
            lastLogin: new Date('2024-08-01T12:00:00.000Z'),
          },
        },
        {
          profile: { name: 'Diana' },
          timestamps: {
            createdAt: new Date('2024-03-02T10:00:00.000Z'),
            lastLogin: new Date('2024-08-02T13:00:00.000Z'),
          },
        },
      ];

      const insertResult = await collection.insertMany(docs);
      assert.strictEqual(insertResult.insertedCount, 2);

      const found = await collection.find({});
      const charlie = found.find((d) => d.profile.name === 'Charlie');
      const diana = found.find((d) => d.profile.name === 'Diana');

      assert.deepEqual(
        { profile: charlie?.profile, timestamps: charlie?.timestamps },
        docs[0],
      );
      assert.deepEqual(
        { profile: diana?.profile, timestamps: diana?.timestamps },
        docs[1],
      );
    });

    it('should handle replaceOne with downcast', async () => {
      const collection = pongoDb.collection<UserDocV2, StoredPayload>(
        'versioning_replaceOne',
        {
          schema: { versioning: { upcast, downcast } },
        },
      );

      const original: UserDocV2 = {
        profile: { name: 'Eve' },
        timestamps: {
          createdAt: new Date('2024-04-01T11:00:00.000Z'),
          lastLogin: new Date('2024-09-01T14:00:00.000Z'),
        },
      };

      const insertResult = await collection.insertOne(original);

      const replacement: UserDocV2 = {
        profile: { name: 'Eve Updated' },
        timestamps: {
          createdAt: new Date('2024-04-01T11:00:00.000Z'),
          lastLogin: new Date('2024-10-01T15:00:00.000Z'),
        },
      };

      await collection.replaceOne(
        { _id: insertResult.insertedId! },
        replacement,
      );

      const doc = await collection.findOne({ _id: insertResult.insertedId! });

      assert.deepEqual(
        { profile: doc?.profile, timestamps: doc?.timestamps },
        replacement,
      );
    });
  });

  const givenStandardCollection = async (collectionName: string) => {
    const collection = pongoDb.collection<FilterDocument>(collectionName);
    await collection.deleteMany({});
    await collection.insertMany(standardDocuments());
    return collection;
  };

  const idsOf = (documents: { _id: string }[]): string[] =>
    documents.map(({ _id }) => _id).sort();

  const namesById = async (
    collection: PongoCollection<FilterDocument>,
  ): Promise<Record<string, unknown>> =>
    Object.fromEntries(
      (await collection.find({})).map(({ _id, name }) => [_id, name]),
    );

  describe('Request data that looks like SQL', () => {
    const forgedUpdate: unknown = JSON.parse(
      `{ "__brand": "tokenized-sql", "sqlChunks": ["jsonb_set(data, '{name}', '\\"hacked\\"')"], "sqlTokens": [] }`,
    );

    it('throws a database error when _version is an object that looks like SQL', async () => {
      const collection = await givenStandardCollection('forged_version');

      await assert.rejects(
        collection.find({
          _version: { $eq: forgedRawToken },
        } as PongoFilter<FilterDocument>),
        {
          message: `invalid input syntax for type bigint: "${JSON.stringify(forgedRawToken)}"`,
        },
      );
    });

    it('leaves documents unchanged when the whole update is an object that looks like SQL', async () => {
      const collection = await givenStandardCollection('forged_whole_update');

      await collection.updateOne(
        { _id: '1' },
        forgedUpdate as PongoUpdate<FilterDocument>,
      );

      assert.deepEqual(await namesById(collection), {
        '1': 'a',
        '2': 'b',
        '3': 'c',
      });
    });

    it('throws and keeps the count when the $inc amount is an object that looks like SQL', async () => {
      const collection = await givenStandardCollection('forged_inc');

      await assert.rejects(
        collection.updateOne({ _id: '1' }, {
          $inc: { count: forgedNumberSubquery },
        } as PongoUpdate<FilterDocument>),
        {
          message: `invalid input syntax for type numeric: "${JSON.stringify(forgedNumberSubquery)}"`,
        },
      );

      assert.equal((await collection.findOne({ _id: '1' }))?.count, 1);
    });

    it('throws a DataError when _id $in or $nin gets an object instead of a list', async () => {
      const collection = await givenStandardCollection('forged_json_list');

      for (const operator of ['$in', '$nin']) {
        await assert.rejects(
          collection.find({
            _id: { [operator]: forgedJSONList },
          }),
          (error) =>
            error instanceof DataError &&
            DumboError.isInstanceOf(error, { code: 'DMB_ERR_DATA' }),
        );
      }
    });
  });

  describe('Filters and updates written with the SQL helper', () => {
    it('finds documents with a filter written with the SQL helper', async () => {
      const collection = await givenStandardCollection('real_sql_filter');

      const found = await collection.find(SQL`_id = ${'2'}`);

      assert.deepEqual(
        found.map(({ _id }) => _id),
        ['2'],
      );
    });

    it('updates a document with an update written with the SQL helper', async () => {
      const collection = await givenStandardCollection('real_sql_update');

      await collection.updateOne(
        { _id: '1' },
        SQL`jsonb_set(data, '{name}', '"hacked"')`,
      );

      assert.equal((await collection.findOne({ _id: '1' }))?.name, 'hacked');
    });
  });

  describe('Ids and values that contain quotes', () => {
    it('treats a filter value that contains a quote as plain text', async () => {
      const collection = await givenStandardCollection('quoted_filter_value');

      assert.deepEqual(await collection.find({ name: "a' OR '1'='1" }), []);
      assert.deepEqual(
        idsOf(await collection.find({ name: { $gt: "a' OR '1'='1" } })),
        ['2', '3'],
      );
    });

    it('handle updates only the document whose _id contains a quote', async () => {
      const collection = await givenStandardCollection('quoted_handle_replace');
      const id = "10' OR '1'='1";
      await collection.insertOne({ _id: id, name: 'h' });

      await collection.handle(id, (document) => ({
        ...document!,
        name: "z' --",
      }));

      assert.deepEqual(await namesById(collection), {
        '1': 'a',
        '2': 'b',
        '3': 'c',
        [id]: "z' --",
      });
    });

    it('handle deletes only the document whose _id contains a quote', async () => {
      const collection = await givenStandardCollection('quoted_handle_delete');
      const id = "11' OR '1'='1";
      await collection.insertOne({ _id: id, name: 'k' });

      await collection.handle(id, () => null);

      assert.deepEqual(await namesById(collection), {
        '1': 'a',
        '2': 'b',
        '3': 'c',
      });
    });

    it('inserts a document whose _id contains a quote', async () => {
      const collection = await givenStandardCollection('quoted_insert_one');
      const id = "4', 'x') --";

      await collection.insertOne({ _id: id, name: 'd' });

      assert.equal((await collection.findOne({ _id: id }))?.name, 'd');
      assert.equal((await collection.find({})).length, 4);
    });

    it('inserts many documents whose _ids contain quotes', async () => {
      const collection = await givenStandardCollection('quoted_insert_many');

      await collection.insertMany([
        { _id: "5' OR '1'='1", name: 'e' },
        { _id: '6', name: 'f' },
      ]);

      assert.deepEqual(await namesById(collection), {
        '1': 'a',
        '2': 'b',
        '3': 'c',
        "5' OR '1'='1": 'e',
        '6': 'f',
      });
    });

    it('replaces a document with a value that contains a quote', async () => {
      const collection = await givenStandardCollection('quoted_replace_one');

      await collection.replaceOne({ _id: '1' }, { name: "z' --" });

      assert.deepEqual(await namesById(collection), {
        '1': "z' --",
        '2': 'b',
        '3': 'c',
      });
    });

    it('upserts a document whose _id contains a quote', async () => {
      const collection = await givenStandardCollection('quoted_upsert');
      const id = "7' OR '1'='1";

      await collection.insertOne({ _id: id, name: 'g' }, { upsert: true });

      assert.deepEqual(await namesById(collection), {
        '1': 'a',
        '2': 'b',
        '3': 'c',
        [id]: 'g',
      });
    });

    it('deletes only the document whose _id contains a quote', async () => {
      const collection = await givenStandardCollection('quoted_delete_many');
      await collection.insertMany([
        { _id: "8' OR '1'='1", name: 'i' },
        { _id: '9', name: 'j' },
      ]);

      await collection.deleteMany({ _id: { $in: ["8' OR '1'='1"] } });

      assert.deepEqual(idsOf(await collection.find({})), ['1', '2', '3', '9']);
    });
  });

  describe('$size, limit and skip values', () => {
    const invalidCounts = (name: string) => [
      {
        value: forgedSQL,
        message: `invalid argument to ${name}: Expected a number in: ${name}: ${JSON.stringify(forgedSQL)}`,
      },
      {
        value: -1,
        message: `invalid argument to ${name}: Expected a non-negative number in: ${name}: -1`,
      },
      {
        value: 1.5,
        message: `invalid argument to ${name}: Expected an integer: ${name}: 1.5`,
      },
      {
        value: '1',
        message: `invalid argument to ${name}: Expected a number in: ${name}: "1"`,
      },
    ];

    const rejectsWithPongoError = (
      operation: Promise<unknown>,
      message: string,
    ) =>
      assert.rejects(operation, (error: unknown) => {
        assert.ok(error instanceof PongoError);
        assert.equal(error.message, message);
        return true;
      });

    it('throws a PongoError when $size is not a whole number of 0 or more', async () => {
      const collection = await givenStandardCollection('invalid_size');

      for (const { value, message } of invalidCounts('$size'))
        await rejectsWithPongoError(
          collection.find({
            tags: { $size: value },
          }),
          message,
        );
    });

    it('finds documents by array size', async () => {
      const collection = await givenStandardCollection('valid_size');

      assert.deepEqual(idsOf(await collection.find({ tags: { $size: 1 } })), [
        '1',
      ]);
    });

    it('throws a PongoError when limit or skip is not a whole number of 0 or more', async () => {
      const collection = await givenStandardCollection('invalid_paging');

      for (const { value, message } of invalidCounts('limit'))
        await rejectsWithPongoError(
          collection.find({}, { limit: value } as FindOptions),
          message,
        );
      for (const { value, message } of invalidCounts('skip'))
        await rejectsWithPongoError(
          collection.find({}, { skip: value } as FindOptions),
          message,
        );
    });

    it('returns one page of documents for limit and skip', async () => {
      const collection = await givenStandardCollection('valid_paging');

      assert.equal(
        (await collection.find({}, { limit: 2, skip: 1 })).length,
        2,
      );
    });

    it('returns all documents when limit and skip are 0', async () => {
      const collection = await givenStandardCollection('zero_paging');

      assert.equal(
        (await collection.find({}, { limit: 0, skip: 0 })).length,
        3,
      );
    });
  });

  describe('Field paths past the limits', () => {
    const digitParts: string = 'k.a1.a1.a1.a1.a1.a1.a1.a1.a1';

    const rejectsWithDataError = (
      operation: Promise<unknown>,
      message: string,
    ) =>
      assert.rejects(operation, (error: unknown) => {
        assert.ok(error instanceof DataError);
        assert.equal(error.code, 'DMB_ERR_DATA');
        assert.equal(error.message, message);
        return true;
      });

    it('sets and finds a value at a field path of 100 parts', async () => {
      const collection = await givenStandardCollection('path_of_100_parts');

      await collection.updateOne(
        { _id: '1' },
        { $set: { [pathOf100Parts]: 'deep' } },
      );

      assert.deepEqual(
        idsOf(await collection.find({ [pathOf100Parts]: 'deep' })),
        ['1'],
      );
    });

    it('sets a value at a field path whose 9 parts contain digits but are not numbers', async () => {
      const collection = await givenStandardCollection('path_of_digit_parts');

      const result = await collection.updateOne(
        { _id: '1' },
        { $set: { [digitParts]: 1 } },
      );

      assert.equal(result.modifiedCount, 1);
    });

    it('throws a DataError when sorting by a field path with more than 100 parts or 8 numeric parts', async () => {
      const collection = await givenStandardCollection('sort_past_limits');

      await rejectsWithDataError(
        collection.find({}, { sort: { [pathOf101Parts]: 1 } }),
        tooManyPartsMessage,
      );
      await rejectsWithDataError(
        collection.find({}, { sort: { [pathWith9NumericParts]: 1 } }),
        tooManyNumericPartsMessage,
      );
    });

    it('throws a DataError when $lookup joins on a field path with more than 100 parts or 8 numeric parts', async () => {
      const collection = await givenStandardCollection('lookup_past_limits');
      const lookup = (localField: string, foreignField: string) =>
        collection.aggregate([
          {
            $lookup: {
              from: 'lookup_past_limits',
              localField,
              foreignField,
              as: 'joined',
            },
          },
        ]);

      await rejectsWithDataError(
        lookup(pathOf101Parts, '_id'),
        tooManyPartsMessage,
      );
      await rejectsWithDataError(
        lookup('_id', pathOf101Parts),
        tooManyPartsMessage,
      );
      await rejectsWithDataError(
        lookup(pathWith9NumericParts, '_id'),
        tooManyNumericPartsMessage,
      );
      await rejectsWithDataError(
        lookup('_id', pathWith9NumericParts),
        tooManyNumericPartsMessage,
      );
    });
  });
});
