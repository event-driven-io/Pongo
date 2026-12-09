import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import {
  sharedMongoDBDatabase,
  type SharedMongoDBDatabase,
} from '@event-driven-io/testing/mongodb';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { MongoClient, type UpdateFilter } from 'mongodb';
import { afterAll, beforeAll, describe } from 'vitest';
import { pongoClient } from '../../core';
import { pgDriver } from '../../pg';
import { sqlite3Driver } from '../../sqlite3';
import type { UpdateDocument } from '../updateCompatibility.cases';
import {
  testUpdateCompatibility,
  type UpdateReference,
} from '../updateCompatibility.features';

describe('update results match MongoDB', () => {
  let mongo: SharedMongoDBDatabase;
  let mongoClient: MongoClient;

  beforeAll(async () => {
    mongo = sharedMongoDBDatabase();
    mongoClient = new MongoClient(mongo.connectionString, {
      directConnection: true,
    });
    await mongoClient.connect();
  });

  afterAll(async () => {
    await mongoClient?.close();
    await mongo?.close();
  });

  const reference: UpdateReference = async (document, update) => {
    const collection = mongoClient
      .db(mongo.databaseName)
      .collection<UpdateDocument>('updates');
    await collection.deleteMany({});
    await collection.insertOne(structuredClone(document));
    await collection.updateOne(
      { _id: document._id },
      update as UpdateFilter<UpdateDocument>,
    );
    const { _id, ...fields } = (await collection.findOne({
      _id: document._id,
    }))!;
    return fields;
  };

  describe('PostgreSQL', () => {
    testUpdateCompatibility(
      async () => {
        const database = await sharedPostgreSQLDatabase();
        const client = pongoClient({
          driver: pgDriver,
          connectionString: database.connectionString,
        });
        return {
          collection: client.db().collection<UpdateDocument>('updates'),
          close: async () => {
            try {
              await client.close();
            } finally {
              await database.close();
            }
          },
        };
      },
      { reference },
    );
  });

  describe('SQLite', () => {
    testUpdateCompatibility(
      () => {
        const client = pongoClient({
          driver: sqlite3Driver,
          connectionString: SQLiteConnectionString(':memory:'),
        });
        return {
          collection: client.db().collection<UpdateDocument>('updates'),
          close: () => client.close(),
        };
      },
      { reference },
    );
  });
});
