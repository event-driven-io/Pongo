import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { describe } from 'vitest';
import { pongoClient } from '../../../core';
import { pgDriver } from '../../../pg';
import type { UpdateDocument } from '../../updateCompatibility.cases';
import { testUpdateCompatibility } from '../../updateCompatibility.features';

describe('PostgreSQL update compatibility', () => {
  testUpdateCompatibility(async () => {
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
  });
});
