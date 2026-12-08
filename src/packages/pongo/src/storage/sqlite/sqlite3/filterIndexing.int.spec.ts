import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
import { describe } from 'vitest';
import { pongoClient, pongoSchema } from '../../../core';
import type { FilterIndexDocument } from '../../filterIndexing.cases';
import { testQueryIndexing } from '../../filterIndexing.features';
import { sqliteSQLBuilder } from '../core';
import { sqlite3Driver } from '.';

describe('SQLite path index configuration', () => {
  const tableName = 'indexed_filters_sqlite';
  testQueryIndexing(
    () => {
      const client = pongoClient({
        driver: sqlite3Driver,
        connectionString: SQLiteConnectionString(':memory:'),
      });
      const collection = client
        .db()
        .collection<FilterIndexDocument>(tableName, {
          definition: pongoSchema.collection<FilterIndexDocument>(tableName, {
            indexes: {
              a: pongoSchema.index(`${tableName}_a_idx`, 'a'),
              nested: pongoSchema.index(`${tableName}_nested_idx`, [
                'nested',
                'a',
              ]),
              label: pongoSchema.index(`${tableName}_label_idx`, [
                'label',
                'text',
              ]),
              document: pongoSchema.index.json(`${tableName}_data_idx`),
            },
          }),
        });
      return {
        collection,
        builder: sqliteSQLBuilder(collection.schema.component, JSONSerializer),
        tableScan: `SCAN ${tableName}`,
        sort: 'USE TEMP B-TREE',
        analyze: () =>
          collection.sql.command(
            SQL`ANALYZE ${collection.schema.component.fullName}`,
          ),
        close: () => client.close(),
      };
    },
    { profile: 'sqlite', tableName },
  );
});
