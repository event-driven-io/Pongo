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
import type { FilterDocument } from '../filterCompatibility.cases';
import {
  testFilterCompatibility,
  type FilterReference,
} from '../filterCompatibility.features';

describe('filter results match MongoDB', () => {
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

  const reference: FilterReference = async (documents, filter) => {
    const collection = mongoClient
      .db(mongo.databaseName)
      .collection<FilterDocument>('filters');
    await collection.deleteMany({});
    if (documents.length)
      await collection.insertMany(structuredClone(documents));
    return (await collection.find(filter).toArray())
      .map(({ _id }) => _id)
      .sort();
  };

  describe('PostgreSQL', () => {
    testFilterCompatibility(
      async () => {
        const database = await sharedPostgreSQLDatabase();
        const client = pongoClient({
          driver: pgDriver,
          connectionString: database.connectionString,
        });
        return {
          collection: client.db().collection<FilterDocument>('filters'),
          close: async () => {
            try {
              await client.close();
            } finally {
              await database.close();
            }
          },
        };
      },
      { database: 'PostgreSQL', positionalPaths: true, reference },
    );
  });

  describe('SQLite', () => {
    testFilterCompatibility(
      () => {
        const client = pongoClient({
          driver: sqlite3Driver,
          connectionString: SQLiteConnectionString(':memory:'),
        });
        return {
          collection: client.db().collection<FilterDocument>('filters'),
          close: () => client.close(),
        };
      },
      { database: 'SQLite', positionalPaths: true, reference },
    );
  });
});
