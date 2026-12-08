import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import {
  sharedMongoDBDatabase,
  type SharedMongoDBDatabase,
} from '@event-driven-io/testing/mongodb';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe } from 'vitest';
import { pongoClient, type PongoFilter } from '../../core';
import { pgDriver } from '../../pg';
import { sqlite3Driver } from '../../sqlite3';
import {
  filterDocuments,
  type FilterDocument,
} from '../filterCompatibility.cases';
import { testFilterCompatibility } from '../filterCompatibility.features';

describe('filter results match MongoDB', () => {
  let mongo: SharedMongoDBDatabase;
  let mongoClient: MongoClient;

  beforeAll(async () => {
    mongo = sharedMongoDBDatabase();
    mongoClient = new MongoClient(mongo.connectionString, {
      directConnection: true,
    });
    await mongoClient.connect();
    await mongoClient
      .db(mongo.databaseName)
      .collection<FilterDocument>('filters')
      .insertMany(structuredClone(filterDocuments));
  });

  afterAll(async () => {
    await mongoClient?.close();
    await mongo?.close();
  });

  const reference = async (filter: PongoFilter<FilterDocument>) =>
    (
      await mongoClient
        .db(mongo.databaseName)
        .collection<FilterDocument>('filters')
        .find(filter)
        .toArray()
    )
      .map(({ k }) => k)
      .sort((a, b) => a - b);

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
      { positionalPaths: true, reference },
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
      { reference },
    );
  });
});
