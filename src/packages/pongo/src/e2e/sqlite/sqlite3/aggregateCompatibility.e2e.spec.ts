import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import { describe } from 'vitest';
import { pongoClient } from '../../../core';
import { sqlite3Driver } from '../../../sqlite3';
import { testAggregateCompatibility } from '../../aggregateCompatibility.features';

describe('SQLite aggregation compatibility', () => {
  testAggregateCompatibility(
    () => {
      const client = pongoClient({
        driver: sqlite3Driver,
        connectionString: SQLiteConnectionString(':memory:'),
      });
      return { db: client.db(), close: () => client.close() };
    },
    { database: 'SQLite' },
  );
});
