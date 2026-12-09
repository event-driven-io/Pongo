import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { describe, expect, it } from 'vitest';
import { pongoClient, pongoSchema } from '../../../core';
import type { FilterIndexDocument } from '../../filterIndexing.cases';
import { testQueryIndexing } from '../../filterIndexing.features';
import { postgresSQLBuilder } from '../core';
import { pgDriver } from '.';

type AnalyzedPlan = {
  'Node Type': string;
  'Relation Name'?: string;
  'Function Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: AnalyzedPlan[];
};

const planNodes = (plan: AnalyzedPlan): AnalyzedPlan[] => [
  plan,
  ...(plan.Plans?.flatMap(planNodes) ?? []),
];

for (const { variant, profile } of [
  { variant: 'jsonb_ops', profile: 'postgresGin' },
  { variant: 'jsonb_path_ops', profile: 'postgresGin' },
  { variant: 'text_paths', profile: 'postgresText' },
  { variant: 'jsonb_values', profile: 'postgresValue' },
  { variant: 'indexed', profile: 'postgresIndexed' },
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
                variant === 'indexed'
                  ? {
                      a: pongoSchema.index.custom(
                        `${tableName}_a_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data -> 'a'))`,
                      ),
                      nested: pongoSchema.index.custom(
                        `${tableName}_nested_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data #> '{nested,a}'))`,
                      ),
                      label: pongoSchema.index(
                        `${tableName}_label_idx`,
                        'label.text',
                      ),
                      title: pongoSchema.index(
                        `${tableName}_title_idx`,
                        'title',
                      ),
                      tagsSize: pongoSchema.index.custom(
                        `${tableName}_tags_size_idx`,
                        ({ tableReference, indexReference }) =>
                          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN jsonb_array_length(data -> 'tags') END))`,
                      ),
                      document: pongoSchema.index.json(`${tableName}_data_idx`),
                    }
                  : variant === 'jsonb_values'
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
                        label: pongoSchema.index(
                          `${tableName}_label_idx`,
                          'label.text',
                        ),
                        title: pongoSchema.index(
                          `${tableName}_title_idx`,
                          'title',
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

it('reuses membership search structures when matching many array documents', async () => {
  const database = await sharedPostgreSQLDatabase();
  const client = pongoClient({
    driver: pgDriver,
    connectionString: database.connectionString,
  });
  try {
    const collection = client
      .db()
      .collection<{ a: number[] }>('array_membership');
    await collection.insertMany(
      Array.from({ length: 1000 }, (_, i) => ({ a: [i, i + 5000] })),
    );
    const values = Array.from({ length: 3000 }, (_, i) => i);
    const filter = { a: { $in: values } };
    expect(await collection.countDocuments(filter)).toBe(1000n);
    const builder = postgresSQLBuilder(
      collection.schema.component,
      JSONSerializer,
    );
    const [row] = await collection.sql.query<{
      'QUERY PLAN': { Plan: AnalyzedPlan }[];
    }>(SQL`EXPLAIN (ANALYZE, FORMAT JSON) ${builder.countDocuments(filter)}`);
    const repeatedBuilds = planNodes(row!['QUERY PLAN'][0]!.Plan).filter(
      (plan) =>
        (plan['Node Type'] === 'Hash' ||
          plan['Function Name'] === 'jsonb_array_elements') &&
        plan['Actual Rows'] >= values.length &&
        plan['Actual Loops'] > 1,
    );
    expect(repeatedBuilds).toEqual([]);
  } finally {
    await client.close();
    await database.close();
  }
});

it('looks up sparse membership values without scanning the range between them', async () => {
  const database = await sharedPostgreSQLDatabase();
  const client = pongoClient({
    driver: pgDriver,
    connectionString: database.connectionString,
  });
  try {
    const collection = client
      .db()
      .collection<{ a: number }>('sparse_membership');
    const table = collection.schema.component.fullName;
    await collection.sql.command(SQL`INSERT INTO ${table} (_id, data, _version)
      SELECT i::text, jsonb_build_object('a', i), 1 FROM generate_series(0, 99999) AS i`);
    await collection.sql.command(
      SQL`CREATE INDEX sparse_membership_a_idx ON ${table} ((data -> 'a'))`,
    );
    await collection.sql.command(SQL`ANALYZE ${table}`);
    const values = [
      0,
      99999,
      ...Array.from({ length: 3000 }, (_, i) => i + 1_000_000),
    ];
    const filter = { a: { $in: values } };
    expect(await collection.countDocuments(filter)).toBe(2n);
    const builder = postgresSQLBuilder(
      collection.schema.component,
      JSONSerializer,
    );
    const [row] = await collection.sql.query<{
      'QUERY PLAN': { Plan: AnalyzedPlan }[];
    }>(SQL`EXPLAIN (ANALYZE, FORMAT JSON) ${builder.countDocuments(filter)}`);
    const scans = planNodes(row!['QUERY PLAN'][0]!.Plan).filter(
      (plan) =>
        plan['Node Type'].includes('Scan') &&
        plan['Node Type'] !== 'Function Scan',
    );
    expect(scans.length).toBeGreaterThan(0);
    for (const scan of scans) {
      expect(scan['Node Type']).not.toBe('Seq Scan');
      expect(
        scan['Actual Rows'] +
          (scan['Rows Removed by Filter'] ?? 0) +
          (scan['Rows Removed by Index Recheck'] ?? 0),
      ).toBeLessThanOrEqual(2);
    }
  } finally {
    await client.close();
    await database.close();
  }
});
