import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { describe } from 'vitest';
import { pongoClient } from '../../../core';
import { pgDriver } from '../../../pg';
import type { FilterDocument } from '../../filterCompatibility.cases';
import { testFilterCompatibility } from '../../filterCompatibility.features';

describe('PostgreSQL filter compatibility', () => {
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
    { database: 'PostgreSQL', positionalPaths: true },
  );
});
