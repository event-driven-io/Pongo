import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import { describe } from 'vitest';
import { pongoClient } from '../../../core';
import { sqlite3Driver } from '../../../sqlite3';
import type { UpdateDocument } from '../../updateCompatibility.cases';
import { testUpdateCompatibility } from '../../updateCompatibility.features';

describe('SQLite update compatibility', () => {
  testUpdateCompatibility(() => {
    const client = pongoClient({
      driver: sqlite3Driver,
      connectionString: SQLiteConnectionString(':memory:'),
    });
    return {
      collection: client.db().collection<UpdateDocument>('updates'),
      close: () => client.close(),
    };
  });
});
