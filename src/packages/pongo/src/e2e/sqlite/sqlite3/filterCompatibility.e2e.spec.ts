import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import { describe } from 'vitest';
import { pongoClient } from '../../../core';
import { sqlite3Driver } from '../../../sqlite3';
import type { FilterDocument } from '../../filterCompatibility.cases';
import { testFilterCompatibility } from '../../filterCompatibility.features';

describe('SQLite filter compatibility', () => {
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
    { database: 'SQLite', positionalPaths: true },
  );
});
