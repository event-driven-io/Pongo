import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import {
  sharedMongoDBDatabase,
  type SharedMongoDBDatabase,
} from '@event-driven-io/testing/mongodb';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe } from 'vitest';
import { pongoClient } from '../../core';
import { pgDriver } from '../../pg';
import { sqlite3Driver } from '../../sqlite3';
import {
  neverCreatedCollection,
  type AggregateDocument,
} from '../aggregateCompatibility.cases';
import {
  testAggregateCompatibility,
  type AggregateReference,
} from '../aggregateCompatibility.features';

describe('aggregation results match MongoDB', () => {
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

  const reference: AggregateReference = async ({
    collection,
    collections,
    pipeline,
  }) => {
    const db = mongoClient.db(mongo.databaseName);
    await db.collection(neverCreatedCollection).drop();
    for (const [name, documents] of Object.entries(collections)) {
      const target = db.collection<AggregateDocument>(name);
      await target.deleteMany({});
      if (documents.length) await target.insertMany(structuredClone(documents));
    }
    return db
      .collection<AggregateDocument>(collection)
      .aggregate<AggregateDocument>(pipeline)
      .toArray();
  };

  describe('PostgreSQL', () => {
    testAggregateCompatibility(
      async () => {
        const database = await sharedPostgreSQLDatabase();
        const client = pongoClient({
          driver: pgDriver,
          connectionString: database.connectionString,
        });
        return {
          db: client.db(),
          close: async () => {
            try {
              await client.close();
            } finally {
              await database.close();
            }
          },
        };
      },
      { database: 'PostgreSQL', reference },
    );
  });

  describe('SQLite', () => {
    testAggregateCompatibility(
      () => {
        const client = pongoClient({
          driver: sqlite3Driver,
          connectionString: SQLiteConnectionString(':memory:'),
        });
        return { db: client.db(), close: () => client.close() };
      },
      { database: 'SQLite', reference },
    );
  });
});
