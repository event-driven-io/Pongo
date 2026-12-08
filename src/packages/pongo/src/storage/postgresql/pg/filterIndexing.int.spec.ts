import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { describe } from 'vitest';
import { pongoClient, pongoSchema } from '../../../core';
import type { FilterIndexDocument } from '../../filterIndexing.cases';
import { testQueryIndexing } from '../../filterIndexing.features';
import { postgresSQLBuilder } from '../core';
import { pgDriver } from '.';

for (const { variant, profile } of [
  { variant: 'jsonb_ops', profile: 'postgresGin' },
  { variant: 'jsonb_path_ops', profile: 'postgresGin' },
  { variant: 'text_paths', profile: 'postgresText' },
  { variant: 'jsonb_values', profile: 'postgresValue' },
] as const) {
  describe(`PostgreSQL ${variant} physical index configuration`, () => {
    const tableName = `indexed_filters_${variant}`;
    testQueryIndexing(
      async () => {
        const database = await sharedPostgreSQLDatabase();
        const client = pongoClient({
          driver: pgDriver,
          connectionString: database.connectionString,
        });
        const collection = client
          .db()
          .collection<FilterIndexDocument>(tableName, {
            definition: pongoSchema.collection<FilterIndexDocument>(tableName, {
              indexes:
                variant === 'jsonb_values'
                  ? {
                      a: pongoSchema.index.custom(
                        `${tableName}_a_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data -> 'a') ASC NULLS FIRST)`,
                      ),
                      nested: pongoSchema.index.custom(
                        `${tableName}_nested_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data #> '{nested,a}') ASC NULLS FIRST)`,
                      ),
                    }
                  : {
                      a: pongoSchema.index.custom(
                        `${tableName}_a_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data #>> '{a}'))`,
                      ),
                      nested: pongoSchema.index.custom(
                        `${tableName}_nested_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data #>> '{nested,a}'))`,
                      ),
                      label: pongoSchema.index.custom(
                        `${tableName}_label_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data #>> '{label,text}'))`,
                      ),
                      title: pongoSchema.index.custom(
                        `${tableName}_title_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data #>> '{title}'))`,
                      ),
                      ...(variant === 'text_paths'
                        ? {}
                        : {
                            document:
                              variant === 'jsonb_path_ops'
                                ? pongoSchema.index.custom(
                                    `${tableName}_data_idx`,
                                    ({ tableReference, indexReference }) =>
                                      SQL`CREATE INDEX ${indexReference} ON ${tableReference} USING GIN (data jsonb_path_ops)`,
                                  )
                                : pongoSchema.index.json(
                                    `${tableName}_data_idx`,
                                  ),
                          }),
                    },
            }),
          });
        return {
          collection,
          builder: postgresSQLBuilder(
            collection.schema.component,
            JSONSerializer,
          ),
          tableScan: `Seq Scan on ${tableName}`,
          sort: 'Sort',
          analyze: () =>
            collection.sql.command(
              SQL`VACUUM (ANALYZE) ${collection.schema.component.fullName}`,
            ),
          close: async () => {
            try {
              await client.close();
            } finally {
              await database.close();
            }
          },
        };
      },
      { profile, tableName },
    );
  });
}
