import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { describe } from 'vitest';
import { pongoClient } from '../../../core';
import { pgDriver } from '../../../pg';
import { testAggregateCompatibility } from '../../aggregateCompatibility.features';

describe('PostgreSQL aggregation compatibility', () => {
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
    { database: 'PostgreSQL' },
  );
});
