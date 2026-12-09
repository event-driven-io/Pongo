import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  pongoClient,
  pongoSchema,
  type PongoClient,
  type PongoCollection,
  type PongoCollectionIndex,
  type PongoFilter,
} from '../../../core';
import { postgresSQLBuilder } from '../core';
import { pgDriver } from '.';

type Document = {
  _id: string;
  title: string;
  label: { text: string };
  a: number;
  status: string;
  tags: string[];
  entries: { name: string; rank: number }[];
};

type QueryPlan = {
  'Node Type': string;
  'Index Name'?: string;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  Plans?: QueryPlan[];
};

const documentsCount = 20_000;
const maxPagesReadThroughIndex = 100;

const queries: ReadonlyArray<{
  query: string;
  filter: PongoFilter<Document>;
  index: (name: string) => PongoCollectionIndex;
  matches: string[];
}> = [
  {
    query: 'string equality',
    filter: { title: 'value-10000' },
    index: (name) => pongoSchema.index(name, 'title'),
    matches: ['10000'],
  },
  {
    query: 'nested string equality',
    filter: { 'label.text': 'value-10000' } as PongoFilter<Document>,
    index: (name) => pongoSchema.index(name, 'label.text'),
    matches: ['10000'],
  },
  {
    query: 'string membership',
    filter: { title: { $in: ['value-10000', 'value-10001'] } },
    index: (name) => pongoSchema.index(name, 'title'),
    matches: ['10000', '10001'],
  },
  {
    query: 'string range',
    filter: { title: { $gte: 'value-10000', $lt: 'value-10002' } },
    index: (name) => pongoSchema.index(name, 'title'),
    matches: ['10000', '10001'],
  },
  {
    query: 'number equality',
    filter: { a: 10000 },
    index: (name) => jsonValueIndex(name, 'a'),
    matches: ['10000'],
  },
  {
    query: 'number membership',
    filter: { a: { $in: [10000, 10001] } },
    index: (name) => jsonValueIndex(name, 'a'),
    matches: ['10000', '10001'],
  },
  {
    query: 'number range',
    filter: { a: { $gte: 10000, $lt: 10002 } },
    index: (name) => jsonValueIndex(name, 'a'),
    matches: ['10000', '10001'],
  },
  {
    query: 'array element equality',
    filter: { tags: 'tag-10001' },
    index: (name) => pongoSchema.index.json(name),
    matches: ['10001'],
  },
  {
    query: 'embedded document equality in an array',
    filter: { entries: { $eq: { name: 'entry', rank: 10000 } } },
    index: (name) => pongoSchema.index.json(name),
    matches: ['10000'],
  },
  {
    query: 'element match',
    filter: { entries: { $elemMatch: { rank: 10000 } } },
    index: (name) => pongoSchema.index.json(name),
    matches: ['10000'],
  },
  {
    query: 'array size',
    filter: { tags: { $size: 0 } },
    index: (name) =>
      pongoSchema.index.custom(
        name,
        ({ tableReference, indexReference }) =>
          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN jsonb_array_length(data -> 'tags') END))`,
      ),
    matches: Array.from({ length: 20 }, (_, i) => String(i * 1000)).sort(),
  },
];

const jsonValueIndex = (name: string, field: string) =>
  pongoSchema.index.custom(
    name,
    ({ tableReference, indexReference }) =>
      SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data -> ${SQL.literal(field)}))`,
  );

describe('PostgreSQL queries with the index they need', () => {
  let client: PongoClient;
  let close: () => Promise<void>;

  const collectionFor = (
    name: string,
    index?: PongoCollectionIndex,
  ): PongoCollection<Document> =>
    client.db().collection<Document>(name, {
      definition: pongoSchema.collection<Document>(name, {
        indexes: index ? { index } : {},
      }),
    });

  const seed = async (collection: PongoCollection<Document>) => {
    const table = collection.schema.component.fullName;
    await collection.sql.command(SQL`INSERT INTO ${table} (_id, data, _version)
      SELECT i::text, jsonb_build_object(
        '_id', i::text,
        'title', 'value-' || i,
        'label', jsonb_build_object('text', 'value-' || i),
        'a', i,
        'status', CASE WHEN i % 100 = 0 THEN 'archived' ELSE 'active' END,
        'tags', CASE WHEN i % 1000 = 0 THEN '[]'::jsonb
          ELSE jsonb_build_array('tag-' || i, 'common') END,
        'entries', jsonb_build_array(jsonb_build_object('name', 'entry', 'rank', i))
      ), 1
      FROM generate_series(0, ${documentsCount - 1}) AS i`);
    await collection.sql.command(SQL`VACUUM (ANALYZE) ${table}`);
  };

  const planOf = async (
    collection: PongoCollection<Document>,
    filter: PongoFilter<Document>,
  ) => {
    const builder = postgresSQLBuilder(
      collection.schema.component,
      JSONSerializer,
    );
    const [row] = await collection.sql.query<{
      'QUERY PLAN': { Plan: QueryPlan }[];
    }>(SQL`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${builder.find(filter)}`);
    const plan = row!['QUERY PLAN'][0]!.Plan;
    const nodes = (node: QueryPlan): QueryPlan[] => [
      node,
      ...(node.Plans?.flatMap(nodes) ?? []),
    ];
    return {
      nodes: nodes(plan).map((node) => node['Node Type']),
      indexes: nodes(plan).flatMap((node) =>
        node['Index Name'] ? [node['Index Name']] : [],
      ),
      pagesRead: plan['Shared Hit Blocks'] + plan['Shared Read Blocks'],
    };
  };

  const idsOf = async (
    collection: PongoCollection<Document>,
    filter: PongoFilter<Document>,
  ) => (await collection.find(filter)).map(({ _id }) => _id).sort();

  let withoutIndex: PongoCollection<Document>;

  beforeAll(async () => {
    const database = await sharedPostgreSQLDatabase();
    client = pongoClient({
      driver: pgDriver,
      connectionString: database.connectionString,
    });
    close = async () => {
      try {
        await client.close();
      } finally {
        await database.close();
      }
    };
    withoutIndex = collectionFor('query_without_index');
    await seed(withoutIndex);
  });

  afterAll(() => close?.());

  describe.each(queries)('$query', ({ query, filter, index, matches }) => {
    const name = `query_index_${query.replaceAll(' ', '_')}`;
    const indexName = `${name}_idx`;
    let withIndex: PongoCollection<Document>;

    beforeAll(async () => {
      withIndex = collectionFor(name, index(indexName));
      await seed(withIndex);
    });

    it('returns the same documents with and without the index', async () => {
      expect(await idsOf(withoutIndex, filter)).toEqual(matches);
      expect(await idsOf(withIndex, filter)).toEqual(matches);
    });

    it(`reads them through the index, touching at most ${maxPagesReadThroughIndex} pages`, async () => {
      const plan = await planOf(withIndex, filter);
      expect(plan.indexes).toContain(indexName);
      expect(plan.nodes.filter((node) => node.endsWith('Seq Scan'))).toEqual(
        [],
      );
      expect(plan.pagesRead).toBeLessThanOrEqual(maxPagesReadThroughIndex);
    });

    it('scans the whole table without the index', async () => {
      const plan = await planOf(withoutIndex, filter);
      expect(plan.nodes).toContainEqual(expect.stringMatching(/Seq Scan$/));
      expect(plan.pagesRead).toBeGreaterThan(maxPagesReadThroughIndex);
    });
  });
});
