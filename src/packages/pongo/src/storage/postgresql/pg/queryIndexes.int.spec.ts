import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { sharedPostgreSQLDatabase } from '@event-driven-io/testing/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  pongoClient,
  pongoSchema,
  type PongoAggregationStage,
  type PongoClient,
  type PongoCollection,
  type PongoCollectionIndex,
  type PongoCollectionSQLBuilder,
  type PongoFilter,
} from '../../../core';
import { postgresSQLBuilder } from '../core';
import { pgDriver } from '.';

type Document = {
  _id: string;
  ref?: string;
  orderId?: string;
  title?: string;
  label?: { text: string | string[] };
  a?: number | number[] | null;
  nested?: { a: number | number[] };
  status?: string;
  tags?: string[];
  entries?: { name: string; rank: number }[];
  groups?: { entries: { rank: number }[] }[];
  nestedArrays?: number[][];
};

type QueryPlan = {
  'Node Type': string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Relation Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Total Cost'?: number;
  'Function Name'?: string;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: QueryPlan[];
};

type QueryIndexCase = {
  query: string;
  filter: PongoFilter<Document>;
  index: (name: string) => PongoCollectionIndex;
  matches: string[];
  maxPagesRead?: number;
  firstMatchScansBecause?: string;
};

const documentsCount = 20_000;
const maxPagesReadThroughIndex = 100;
const manyValuesMisestimate =
  'PostgreSQL expects each listed value to match a row, so it expects an early match from a sequential scan';

const numberIndex = (name: string, path: string) =>
  pongoSchema.index(name, path, { type: 'number' });

const textIndex = (name: string, path: string) => pongoSchema.index(name, path);

const documentIndex = (name: string) => pongoSchema.index.json(name);

const documentPathIndex = (name: string) =>
  pongoSchema.index.custom(
    name,
    ({ tableReference, indexReference }) =>
      SQL`CREATE INDEX ${indexReference} ON ${tableReference} USING GIN (data jsonb_path_ops)`,
  );

const arraySizeIndex = (name: string, path: string) =>
  pongoSchema.index.custom(
    name,
    ({ tableReference, indexReference }) =>
      SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((CASE WHEN jsonb_typeof(data -> ${SQL.literal(path)}) = 'array' THEN jsonb_array_length(data -> ${SQL.literal(path)}) END))`,
  );

const unusedValues = (count: number) =>
  Array.from({ length: count }, (_, i) => i + 1_000_000);

const queries: QueryIndexCase[] = [
  {
    query: 'number equality',
    filter: { a: 10000 },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000'],
  },
  {
    query: 'number equality matching an array element',
    filter: { a: 20000 },
    index: (name) => numberIndex(name, 'a'),
    matches: ['array'],
  },
  {
    query: 'array equality',
    filter: { a: [20000] },
    index: (name) => numberIndex(name, 'a'),
    matches: ['array'],
  },
  {
    query: 'null equality matching null and missing fields',
    filter: { a: null },
    index: (name) => numberIndex(name, 'a'),
    matches: ['missing', 'null'],
  },
  {
    query: 'number membership',
    filter: { a: { $in: [10000, 20000] } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000', 'array'],
  },
  {
    query: 'number membership with 64 values',
    filter: { a: { $in: [10000, 20000, ...unusedValues(62)] } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000', 'array'],
    firstMatchScansBecause: manyValuesMisestimate,
  },
  {
    query: 'number membership with 65 values',
    filter: { a: { $in: [10000, 20000, ...unusedValues(63)] } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000', 'array'],
    firstMatchScansBecause: manyValuesMisestimate,
  },
  {
    query: 'number membership with 3000 values',
    filter: { a: { $in: [10000, 20000, ...unusedValues(2998)] } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000', 'array'],
    firstMatchScansBecause: manyValuesMisestimate,
  },
  {
    query: 'number greater than',
    filter: { a: { $gt: 19998 } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['19999', 'array'],
  },
  {
    query: 'number greater than or equal',
    filter: { a: { $gte: 19999 } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['19999', 'array'],
  },
  {
    query: 'number less than',
    filter: { a: { $lt: 1 } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['0'],
  },
  {
    query: 'number less than or equal',
    filter: { a: { $lte: 0 } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['0'],
  },
  {
    query: 'number range',
    filter: { a: { $gte: 10000, $lt: 10002 } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000', '10001'],
  },
  {
    query: 'or of number equalities',
    filter: { $or: [{ a: 10000 }, { a: 20000 }] },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000', 'array'],
  },
  {
    query: 'number equality with a negation',
    filter: { a: 10000, $nor: [{ tags: 'target' }] },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000'],
  },
  {
    query: 'number equality with all',
    filter: { a: 10001, tags: { $all: ['tag-10001'] } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10001'],
  },
  {
    query: 'number equality with element match',
    filter: { a: 10000, entries: { $elemMatch: { rank: 10000 } } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10000'],
  },
  {
    query: 'number equality with size',
    filter: { a: 10001, tags: { $size: 2 } },
    index: (name) => numberIndex(name, 'a'),
    matches: ['10001'],
  },
  {
    query: 'nested number equality',
    filter: { nested: { a: 10000 } },
    index: (name) => numberIndex(name, 'nested.a'),
    matches: ['10000'],
  },
  {
    query: 'nested number equality matching an array element',
    filter: { nested: { a: 20000 } },
    index: (name) => numberIndex(name, 'nested.a'),
    matches: ['array'],
  },
  {
    query: 'nested number membership',
    filter: { 'nested.a': { $in: [10000, 20000] } } as PongoFilter<Document>,
    index: (name) => numberIndex(name, 'nested.a'),
    matches: ['10000', 'array'],
  },
  {
    query: 'nested number membership with 3000 values',
    filter: {
      'nested.a': { $in: [10000, 20000, ...unusedValues(2998)] },
    } as PongoFilter<Document>,
    index: (name) => numberIndex(name, 'nested.a'),
    matches: ['10000', 'array'],
  },
  {
    query: 'nested number range',
    filter: { 'nested.a': { $gt: 19998 } } as PongoFilter<Document>,
    index: (name) => numberIndex(name, 'nested.a'),
    matches: ['19999', 'array'],
  },
  {
    query: 'string equality',
    filter: { title: 'value-10000' },
    index: (name) => textIndex(name, 'title'),
    matches: ['10000'],
  },
  {
    query: 'nested string equality',
    filter: { 'label.text': 'value-10000' } as PongoFilter<Document>,
    index: (name) => textIndex(name, 'label.text'),
    matches: ['10000'],
  },
  {
    query: 'nested string equality matching an array element',
    filter: { 'label.text': 'value-20000' } as PongoFilter<Document>,
    index: (name) => textIndex(name, 'label.text'),
    matches: ['array'],
  },
  {
    query: 'string membership',
    filter: { title: { $in: ['value-10000', 'value-10001'] } },
    index: (name) => textIndex(name, 'title'),
    matches: ['10000', '10001'],
  },
  {
    query: 'string range',
    filter: { title: { $gte: 'value-10000', $lt: 'value-10002' } },
    index: (name) => textIndex(name, 'title'),
    matches: ['10000', '10001'],
  },
  {
    query: 'nested string greater than',
    filter: { 'label.text': { $gt: 'value-9998' } } as PongoFilter<Document>,
    index: (name) => textIndex(name, 'label.text'),
    matches: ['9999'],
  },
  {
    query: 'number equality through the document index',
    filter: { a: 10000 },
    index: documentIndex,
    matches: ['10000'],
  },
  {
    query: 'array element equality',
    filter: { tags: 'tag-10001' },
    index: documentIndex,
    matches: ['10001'],
  },
  {
    query: 'array element equality through the jsonb_path_ops index',
    filter: { tags: 'tag-10001' },
    index: documentPathIndex,
    matches: ['10001'],
  },
  {
    query: 'string membership through the document index',
    filter: { title: { $in: ['value-10000', 'value-10001'] } },
    index: documentIndex,
    matches: ['10000', '10001'],
  },
  {
    query: 'nested string membership through the document index',
    filter: {
      'label.text': { $in: ['value-10000', 'value-10001'] },
    } as PongoFilter<Document>,
    index: documentIndex,
    matches: ['10000', '10001'],
  },
  {
    query: 'number membership through the document index',
    filter: { a: { $in: [10000, 20000] } },
    index: documentIndex,
    matches: ['10000', 'array'],
  },
  {
    query: 'number membership with 64 values through the document index',
    filter: { a: { $in: [10000, 20000, ...unusedValues(62)] } },
    index: documentIndex,
    matches: ['10000', 'array'],
    maxPagesRead: 250,
  },
  {
    query: 'array element membership through the document index',
    filter: { tags: { $in: ['tag-10001', 'tag-10002'] } },
    index: documentIndex,
    matches: ['10001', '10002'],
  },
  {
    query: 'embedded document equality',
    filter: { nested: { $eq: { a: 10000 } } },
    index: documentIndex,
    matches: ['10000'],
  },
  {
    query: 'embedded document equality in an array',
    filter: { entries: { $eq: { name: 'entry', rank: 10000 } } },
    index: documentIndex,
    matches: ['10000'],
  },
  {
    query: 'embedded document equality through arrays of documents',
    filter: {
      'groups.entries': { $eq: { rank: 10000 } },
    } as PongoFilter<Document>,
    index: documentIndex,
    matches: ['10000'],
    maxPagesRead: 150,
  },
  {
    query: 'embedded document equality through the jsonb_path_ops index',
    filter: { entries: { $eq: { name: 'entry', rank: 10000 } } },
    index: documentPathIndex,
    matches: ['10000'],
  },
  {
    query: 'all',
    filter: { tags: { $all: ['target'] } },
    index: documentIndex,
    matches: ['array'],
  },
  {
    query: 'all with 1000 values',
    filter: { a: { $all: Array.from({ length: 1000 }, (_, i) => i) } },
    index: documentIndex,
    matches: [],
    maxPagesRead: 3100,
  },
  {
    query: 'element match',
    filter: { entries: { $elemMatch: { rank: 10000 } } },
    index: documentIndex,
    matches: ['10000'],
  },
  {
    query: 'positional equality',
    filter: { 'nestedArrays.0': 10000 } as PongoFilter<Document>,
    index: documentIndex,
    matches: ['10000'],
  },
  {
    query: 'positional array equality',
    filter: { 'nestedArrays.0': { $eq: [10000] } } as PongoFilter<Document>,
    index: documentIndex,
    matches: ['10000'],
  },
  {
    query: 'positional element match',
    filter: {
      'groups.0.entries': { $elemMatch: { rank: 10000 } },
    } as PongoFilter<Document>,
    index: documentIndex,
    matches: ['10000'],
    maxPagesRead: 300,
  },
  {
    query: 'array size',
    filter: { tags: { $size: 0 } },
    index: (name) => arraySizeIndex(name, 'tags'),
    matches: [
      ...Array.from({ length: 20 }, (_, i) => String(i * 1000)),
      'missing',
      'null',
    ].sort(),
  },
];

const unservedQueries: {
  query: string;
  filter: PongoFilter<Document>;
  index: (name: string) => PongoCollectionIndex;
}[] = [
  {
    query: 'not equal',
    filter: { a: { $ne: 1 } },
    index: (name) => numberIndex(name, 'a'),
  },
  {
    query: 'not in',
    filter: { a: { $nin: [1] } },
    index: (name) => numberIndex(name, 'a'),
  },
  {
    query: 'nor',
    filter: { $nor: [{ a: 1 }] },
    index: (name) => numberIndex(name, 'a'),
  },
  {
    query: 'null equality, as missing fields are not in the document index',
    filter: { a: null },
    index: documentIndex,
  },
];

const operationsReadingAllMatches = (
  builder: PongoCollectionSQLBuilder,
  filter: PongoFilter<Document>,
): Record<string, SQL> => ({
  countDocuments: builder.countDocuments(filter),
  updateMany: builder.updateMany(filter, { $set: { status: 'updated' } }),
  deleteMany: builder.deleteMany(filter),
});

const operationsStoppingAtFirstMatch = (
  builder: PongoCollectionSQLBuilder,
  filter: PongoFilter<Document>,
): Record<string, SQL> => ({
  findOne: builder.findOne(filter),
  updateOne: builder.updateOne(filter, { $set: { status: 'updated' } }),
  replaceOne: builder.replaceOne(filter, { status: 'replaced' }),
  deleteOne: builder.deleteOne(filter),
});

const planNodes = (node: QueryPlan): QueryPlan[] => [
  node,
  ...(node.Plans?.flatMap(planNodes) ?? []),
];

describe('PostgreSQL queries with the index they need', () => {
  let client: PongoClient;
  let close: () => Promise<void>;
  let withoutIndex: PongoCollection<Document>;

  const collectionFor = (
    name: string,
    indexes: Record<string, PongoCollectionIndex> = {},
  ): PongoCollection<Document> =>
    client.db().collection<Document>(name, {
      definition: pongoSchema.collection<Document>(name, { indexes }),
    });

  const seed = async (collection: PongoCollection<Document>) => {
    const table = collection.schema.component.fullName;
    await collection.sql.command(SQL`INSERT INTO ${table} (_id, data, _version)
      SELECT i::text, jsonb_build_object(
        '_id', i::text,
        'title', 'value-' || i,
        'label', jsonb_build_object('text', 'value-' || i),
        'a', i,
        'nested', jsonb_build_object('a', i),
        'status', CASE WHEN i % 100 = 0 THEN 'archived' ELSE 'active' END,
        'tags', CASE WHEN i % 1000 = 0 THEN '[]'::jsonb
          ELSE jsonb_build_array('tag-' || i, 'common') END,
        'entries', jsonb_build_array(jsonb_build_object('name', 'entry', 'rank', i)),
        'groups', jsonb_build_array(jsonb_build_object('entries', jsonb_build_array(jsonb_build_object('rank', i)))),
        'nestedArrays', jsonb_build_array(jsonb_build_array(i))
      ), 1
      FROM generate_series(0, ${documentsCount - 1}) AS i`);
    await collection.insertMany([
      {
        _id: 'array',
        title: 'value-20000',
        label: { text: ['value-20000'] },
        a: [20000],
        nested: { a: [20000] },
        tags: ['target'],
        entries: [{ name: 'target', rank: 20000 }],
        groups: [{ entries: [{ rank: 20000 }] }],
        nestedArrays: [[20000]],
      },
      { _id: 'missing', tags: [] },
      { _id: 'null', a: null, tags: [] },
    ]);
    await collection.sql.command(SQL`VACUUM (ANALYZE) ${table}`);
  };

  const explain = async (
    collection: PongoCollection<Document>,
    sql: SQL,
    options: { analyze: boolean },
  ) => {
    const [row] = await collection.sql.query<{
      'QUERY PLAN': { Plan: QueryPlan }[];
    }>(
      options.analyze
        ? SQL`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`
        : SQL`EXPLAIN (FORMAT JSON) ${sql}`,
    );
    const plan = row!['QUERY PLAN'][0]!.Plan;
    const nodes = planNodes(plan);
    return {
      nodes,
      scans: nodes.filter((node) => node['Node Type'].endsWith('Seq Scan')),
      indexConditions: nodes.flatMap((node) =>
        node['Index Name'] && node['Index Cond'] ? [node['Index Name']] : [],
      ),
      pagesRead:
        (plan['Shared Hit Blocks'] ?? 0) + (plan['Shared Read Blocks'] ?? 0),
    };
  };

  const builderOf = (collection: PongoCollection<Document>) =>
    postgresSQLBuilder(collection.schema.component, JSONSerializer);

  const idsOf = async (
    collection: PongoCollection<Document>,
    filter: PongoFilter<Document>,
  ) => (await collection.find(filter)).map(({ _id }) => _id).sort();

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

  const expectIndexUsed = async (
    collection: PongoCollection<Document>,
    indexName: string,
    operations: Record<string, SQL>,
  ) => {
    for (const [operation, sql] of Object.entries(operations)) {
      const plan = await explain(collection, sql, { analyze: false });
      expect(plan.scans, operation).toEqual([]);
      expect(plan.indexConditions, operation).toContain(indexName);
    }
  };

  describe.each(queries.map((query, position) => ({ ...query, position })))(
    '$query',
    ({
      position,
      filter,
      index,
      matches,
      maxPagesRead = maxPagesReadThroughIndex,
      firstMatchScansBecause,
    }) => {
      const name = `query_index_${position}`;
      const indexName = `${name}_idx`;
      let withIndex: PongoCollection<Document>;

      beforeAll(async () => {
        withIndex = collectionFor(name, { index: index(indexName) });
        await seed(withIndex);
      });

      it('returns the same documents with and without the index', async () => {
        expect(await idsOf(withoutIndex, filter)).toEqual(matches);
        expect(await idsOf(withIndex, filter)).toEqual(matches);
      });

      it(`finds them through the index, reading at most ${maxPagesRead} pages`, async () => {
        const plan = await explain(
          withIndex,
          builderOf(withIndex).find(filter),
          {
            analyze: true,
          },
        );
        expect(plan.indexConditions).toContain(indexName);
        expect(plan.scans).toEqual([]);
        expect(plan.pagesRead).toBeLessThanOrEqual(maxPagesRead);
      });

      it('counts, updates and deletes all matches through the index', async () => {
        await expectIndexUsed(
          withIndex,
          indexName,
          operationsReadingAllMatches(builderOf(withIndex), filter),
        );
      });

      if (firstMatchScansBecause)
        it(`finds the first match with a scan: ${firstMatchScansBecause}`, async () => {
          for (const sql of Object.values(
            operationsStoppingAtFirstMatch(builderOf(withIndex), filter),
          )) {
            const plan = await explain(withIndex, sql, { analyze: false });
            expect(plan.scans).not.toEqual([]);
          }
        });
      else
        it('finds, updates, replaces and deletes the first match through the index', async () => {
          await expectIndexUsed(
            withIndex,
            indexName,
            operationsStoppingAtFirstMatch(builderOf(withIndex), filter),
          );
        });

      it('scans the whole table without the index', async () => {
        const plan = await explain(
          withoutIndex,
          builderOf(withoutIndex).find(filter),
          { analyze: true },
        );
        expect(plan.scans).not.toEqual([]);
        expect(plan.pagesRead).toBeGreaterThan(maxPagesReadThroughIndex);
      });
    },
  );

  describe.each(
    unservedQueries.map((query, position) => ({ ...query, position })),
  )('$query', ({ position, filter, index }) => {
    const name = `query_unserved_${position}`;
    let withIndex: PongoCollection<Document>;

    beforeAll(async () => {
      withIndex = collectionFor(name, { index: index(`${name}_idx`) });
      await seed(withIndex);
    });

    it('scans the whole table even with the index', async () => {
      const plan = await explain(withIndex, builderOf(withIndex).find(filter), {
        analyze: false,
      });
      expect(plan.scans).not.toEqual([]);
    });
  });

  describe('primary key', () => {
    const primaryKey = 'query_without_index_pkey';

    it('finds a document by id through the primary key', async () => {
      const plan = await explain(
        withoutIndex,
        builderOf(withoutIndex).find({ _id: '10000' }),
        { analyze: false },
      );
      expect(plan.indexConditions).toContain(primaryKey);
      expect(plan.scans).toEqual([]);
    });

    it.each([
      {
        name: 'replacement',
        sql: (builder: PongoCollectionSQLBuilder) =>
          builder.replaceMany([{ _id: '10000', status: 'replaced' }]),
      },
      {
        name: 'versioned replacement',
        sql: (builder: PongoCollectionSQLBuilder) =>
          builder.replaceMany([
            { _id: '10000', _version: 1n, status: 'replaced' },
          ]),
      },
      {
        name: 'deletion',
        sql: (builder: PongoCollectionSQLBuilder) =>
          builder.deleteManyByIds([{ _id: '10000' }]),
      },
      {
        name: 'versioned deletion',
        sql: (builder: PongoCollectionSQLBuilder) =>
          builder.deleteManyByIds([{ _id: '10000', _version: 1n }]),
      },
    ])('uses the primary key for batch $name', async ({ sql }) => {
      const plan = await explain(withoutIndex, sql(builderOf(withoutIndex)), {
        analyze: false,
      });
      expect(plan.indexConditions).toContain(primaryKey);
      expect(plan.scans).toEqual([]);
    });

    it('pages through ids sorted by the primary key', async () => {
      const options = { sort: { _id: 1 as const }, skip: 2, limit: 2 };
      const plan = await explain(
        withoutIndex,
        builderOf(withoutIndex).find({}, options),
        { analyze: false },
      );
      expect(plan.nodes.map((node) => node['Index Name'])).toContain(
        primaryKey,
      );
      expect(plan.nodes.map((node) => node['Node Type'])).not.toContain('Sort');
      expect(
        (await withoutIndex.find({}, options)).map(({ _id }) => _id),
      ).toEqual(['10', '100']);
    });
  });

  describe('sorting by a number', () => {
    let withIndex: PongoCollection<Document>;
    const indexName = 'query_index_sorting_a_idx';

    beforeAll(async () => {
      withIndex = collectionFor('query_index_sorting', {
        a: pongoSchema.index.custom(
          indexName,
          ({ tableReference, indexReference }) =>
            SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data -> 'a') ASC NULLS FIRST)`,
        ),
      });
      await seed(withIndex);
    });

    it.each([
      { direction: 1 as const, skip: 2, ids: ['0', '1'] },
      { direction: -1 as const, skip: 1, ids: ['19999', '19998'] },
    ])(
      'pages through direction $direction in index order without sorting',
      async ({ direction, skip, ids }) => {
        const options = { sort: { a: direction }, skip, limit: 2 };
        const plan = await explain(
          withIndex,
          builderOf(withIndex).find({}, options),
          { analyze: false },
        );
        expect(plan.nodes.map((node) => node['Index Name'])).toContain(
          indexName,
        );
        expect(plan.nodes.map((node) => node['Node Type'])).not.toContain(
          'Sort',
        );
        expect(
          (await withIndex.find({}, options)).map(({ _id }) => _id),
        ).toEqual(ids);
      },
    );

    it.each([
      { direction: 1 as const, skip: 2, ids: ['0', '1'] },
      { direction: -1 as const, skip: 1, ids: ['19999', '19998'] },
    ])(
      'pages $sort direction $direction through the index without sorting',
      async ({ direction, skip, ids }) => {
        const pipeline = [
          { $sort: { a: direction } },
          { $skip: skip },
          { $limit: 2 },
        ];
        const plan = await explain(
          withIndex,
          builderOf(withIndex).aggregate(pipeline, new Map()),
          { analyze: false },
        );
        expect(plan.nodes.map((node) => node['Index Name'])).toContain(
          indexName,
        );
        expect(plan.nodes.map((node) => node['Node Type'])).not.toContain(
          'Sort',
        );
        expect(
          (await withIndex.aggregate(pipeline)).map(({ _id }) => _id),
        ).toEqual(ids);
      },
    );
  });

  describe('large membership lists', () => {
    it('builds the list once when matching many array documents', async () => {
      const collection = client
        .db()
        .collection<{ a: number[] }>('query_index_array_membership');
      await collection.insertMany(
        Array.from({ length: 1000 }, (_, i) => ({ a: [i, i + 5000] })),
      );
      const values = Array.from({ length: 3000 }, (_, i) => i);
      const filter = { a: { $in: values } };
      expect(await collection.countDocuments(filter)).toBe(1000n);
      const [row] = await collection.sql.query<{
        'QUERY PLAN': { Plan: QueryPlan }[];
      }>(
        SQL`EXPLAIN (ANALYZE, FORMAT JSON) ${postgresSQLBuilder(
          collection.schema.component,
          JSONSerializer,
        ).countDocuments(filter)}`,
      );
      const repeatedBuilds = planNodes(row!['QUERY PLAN'][0]!.Plan).filter(
        (node) =>
          (node['Node Type'] === 'Hash' ||
            node['Function Name'] === 'jsonb_array_elements') &&
          (node['Actual Rows'] ?? 0) >= values.length &&
          (node['Actual Loops'] ?? 0) > 1,
      );
      expect(repeatedBuilds).toEqual([]);
    });

    it('looks up sparse values without reading the range between them', async () => {
      const collection = client
        .db()
        .collection<{ a: number }>('query_index_sparse_membership');
      const table = collection.schema.component.fullName;
      await collection.sql
        .command(SQL`INSERT INTO ${table} (_id, data, _version)
        SELECT i::text, jsonb_build_object('a', i), 1 FROM generate_series(0, 99999) AS i`);
      await collection.sql.command(
        SQL`CREATE INDEX query_index_sparse_membership_a_idx ON ${table} ((data -> 'a'))`,
      );
      await collection.sql.command(SQL`ANALYZE ${table}`);
      const filter = { a: { $in: [0, 99999, ...unusedValues(3000)] } };
      expect(await collection.countDocuments(filter)).toBe(2n);
      const [row] = await collection.sql.query<{
        'QUERY PLAN': { Plan: QueryPlan }[];
      }>(
        SQL`EXPLAIN (ANALYZE, FORMAT JSON) ${postgresSQLBuilder(
          collection.schema.component,
          JSONSerializer,
        ).countDocuments(filter)}`,
      );
      const scans = planNodes(row!['QUERY PLAN'][0]!.Plan).filter(
        (node) =>
          node['Node Type'].includes('Scan') &&
          node['Node Type'] !== 'Function Scan',
      );
      expect(scans.length).toBeGreaterThan(0);
      for (const scan of scans) {
        expect(scan['Node Type']).not.toBe('Seq Scan');
        expect(
          (scan['Actual Rows'] ?? 0) +
            (scan['Rows Removed by Filter'] ?? 0) +
            (scan['Rows Removed by Index Recheck'] ?? 0),
        ).toBeLessThanOrEqual(2);
      }
    });
  });

  describe('aggregation', () => {
    const ordersName = 'query_aggregation_orders';
    const titleIndex = 'query_aggregation_orders_title_idx';
    const ordersPrimaryKey = 'query_aggregation_orders_pkey';
    let orders: PongoCollection<Document>;
    let customers: PongoCollection<Document>;

    const ordersTarget = () =>
      new Map([
        [
          ordersName,
          {
            tableReference: orders.schema.component.fullName,
            collection: orders.schema.component,
          },
        ],
      ]);

    beforeAll(async () => {
      orders = collectionFor(ordersName, {
        title: pongoSchema.index(titleIndex, 'title'),
      });
      await seed(orders);
      customers = client
        .db()
        .collection<Document>('query_aggregation_customers');
      await customers.insertMany([
        { _id: 'c1', ref: 'value-10', orderId: '10' },
        { _id: 'c2', ref: 'value-20000', orderId: 'array' },
      ]);
      await customers.sql.command(
        SQL`ANALYZE ${customers.schema.component.fullName}`,
      );
    });

    const ordersScans = (plan: { nodes: QueryPlan[] }) =>
      plan.nodes.filter(
        (node) =>
          node['Node Type'].endsWith('Seq Scan') &&
          node['Relation Name'] === ordersName,
      );

    it('filters a leading $match through the index', async () => {
      const plan = await explain(
        orders,
        builderOf(orders).aggregate(
          [{ $match: { title: 'value-10' } }],
          new Map(),
        ),
        { analyze: false },
      );
      expect(plan.indexConditions).toContain(titleIndex);
      expect(plan.scans).toEqual([]);
    });

    it('filters $match after $lookup through the index when it does not use the joined field', async () => {
      const plan = await explain(
        orders,
        builderOf(orders).aggregate(
          [
            {
              $lookup: {
                from: ordersName,
                localField: '_id',
                foreignField: '_id',
                as: 'same',
              },
            },
            { $match: { title: 'value-10' } },
          ],
          ordersTarget(),
        ),
        { analyze: false },
      );
      expect(plan.indexConditions).toContain(titleIndex);
      expect(plan.scans).toEqual([]);
    });

    it('joins the other collection through the index on the foreign field', async () => {
      const pipeline = [
        {
          $lookup: {
            from: ordersName,
            localField: 'ref',
            foreignField: 'title',
            as: 'orders',
          },
        },
      ];
      const plan = await explain(
        customers,
        builderOf(customers).aggregate(pipeline, ordersTarget()),
        { analyze: true },
      );
      expect(plan.indexConditions).toContain(titleIndex);
      expect(ordersScans(plan)).toEqual([]);
      expect(plan.pagesRead).toBeLessThanOrEqual(maxPagesReadThroughIndex);
      expect(
        (await customers.aggregate<{ orders: { _id: string }[] }>(pipeline))
          .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
          .sort(),
      ).toEqual([
        ['c1', ['10']],
        ['c2', ['array']],
      ]);
    });

    it('reads the other collection a fixed number of times, not once per document, when the foreign field has no index', async () => {
      const unindexedCustomers = client
        .db()
        .collection<Document>('query_aggregation_unindexed_customers');
      await unindexedCustomers.insertMany(
        Array.from({ length: 50 }, (_, i) => ({
          _id: `c${i}`,
          ref: `value-${i * 10}`,
        })),
      );
      await unindexedCustomers.sql.command(
        SQL`ANALYZE ${unindexedCustomers.schema.component.fullName}`,
      );
      const [ordersSize] = await orders.sql.query<{ pages: number }>(
        SQL`SELECT (pg_relation_size(oid) / current_setting('block_size')::int)::int AS pages FROM pg_class WHERE relname = ${ordersName}`,
      );
      const pipeline = [
        {
          $lookup: {
            from: ordersName,
            localField: 'ref',
            foreignField: 'label.text',
            as: 'orders',
          },
        },
      ];

      const plan = await explain(
        unindexedCustomers,
        builderOf(unindexedCustomers).aggregate(pipeline, ordersTarget()),
        { analyze: true },
      );

      expect(plan.pagesRead).toBeLessThanOrEqual(3 * ordersSize!.pages);
      expect(
        (
          await unindexedCustomers.aggregate<{ orders: { _id: string }[] }>(
            pipeline,
          )
        )
          .filter(({ _id }) => _id === 'c0' || _id === 'c1')
          .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
          .sort(),
      ).toEqual([
        ['c0', ['0']],
        ['c1', ['10']],
      ]);
    });

    it('reads the other collection in one pass when it has a custom index on another field', async () => {
      const sized = collectionFor('query_aggregation_sized_orders', {
        tags: arraySizeIndex('query_aggregation_sized_orders_tags_idx', 'tags'),
      });
      await seed(sized);
      const pipeline = [
        {
          $lookup: {
            from: 'query_aggregation_sized_orders',
            localField: 'ref',
            foreignField: 'label.text',
            as: 'orders',
          },
        },
      ];

      const plan = await explain(
        customers,
        builderOf(customers).aggregate(
          pipeline,
          new Map([
            [
              'query_aggregation_sized_orders',
              {
                tableReference: sized.schema.component.fullName,
                collection: sized.schema.component,
              },
            ],
          ]),
        ),
        { analyze: true },
      );

      expect(
        plan.nodes
          .filter(
            (node) =>
              node['Node Type'].endsWith('Seq Scan') &&
              node['Relation Name'] === 'query_aggregation_sized_orders',
          )
          .map((node) => node['Actual Loops']),
      ).toEqual([1]);
      expect(
        (await customers.aggregate<{ orders: { _id: string }[] }>(pipeline))
          .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
          .sort(),
      ).toEqual([
        ['c1', ['10']],
        ['c2', ['array']],
      ]);
    });

    it.each([
      {
        foreignIndex: 'without an index on the foreign field',
        locals: 'query_aggregation_tagged',
        target: () =>
          Promise.resolve({ name: ordersName, targets: ordersTarget() }),
      },
      {
        foreignIndex: 'with a declared index on the foreign field',
        locals: 'query_aggregation_indexed_tagged',
        target: async () => {
          const name = 'query_aggregation_tagged_orders';
          const tagged = collectionFor(name, {
            tags: textIndex('query_aggregation_tagged_orders_tags_idx', 'tags'),
          });
          await seed(tagged);
          return {
            name,
            targets: new Map([
              [
                name,
                {
                  tableReference: tagged.schema.component.fullName,
                  collection: tagged.schema.component,
                },
              ],
            ]),
          };
        },
      },
    ])(
      'matches array values of the other collection $foreignIndex by value, so the work grows with its documents and not with their product with the looked-up documents',
      async ({ locals, target }) => {
        const { name, targets } = await target();
        const tagged = client.db().collection<Document>(locals);
        await tagged.insertMany(
          Array.from({ length: 200 }, (_, i) => ({
            _id: `t${i}`,
            tag: `tag-${i * 100 + 1}`,
          })),
        );
        await tagged.sql.command(
          SQL`ANALYZE ${tagged.schema.component.fullName}`,
        );
        const pipeline = [
          {
            $lookup: {
              from: name,
              localField: 'tag',
              foreignField: 'tags',
              as: 'orders',
            },
          },
        ];

        const plan = await explain(
          tagged,
          builderOf(tagged).aggregate(pipeline, targets),
          { analyze: true },
        );

        expect(
          Math.max(
            ...plan.nodes.map(
              (node) =>
                (node['Actual Rows'] ?? 0) * (node['Actual Loops'] ?? 1),
            ),
          ),
        ).toBeLessThanOrEqual(4 * documentsCount);
        expect(
          (await tagged.aggregate<{ orders: { _id: string }[] }>(pipeline))
            .filter(({ _id }) => _id === 't0' || _id === 't199')
            .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
            .sort(),
        ).toEqual([
          ['t0', ['1']],
          ['t199', ['19901']],
        ]);
      },
    );

    it('reads the other collection in one pass when the foreign field has no index and fewer documents than expected reach the lookup', async () => {
      const ranked = collectionFor('query_aggregation_ranked', {
        a: numberIndex('query_aggregation_ranked_a_idx', 'a'),
      });
      await seed(ranked);
      const pipeline = [
        { $match: { a: { $gte: 100, $lt: 150 } } },
        {
          $lookup: {
            from: ordersName,
            localField: 'title',
            foreignField: 'label.text',
            as: 'orders',
          },
        },
      ];

      const plan = await explain(
        ranked,
        builderOf(ranked).aggregate(pipeline, ordersTarget()),
        { analyze: true },
      );

      expect(ordersScans(plan).map((node) => node['Actual Loops'])).toEqual([
        1,
      ]);
      expect(
        (await ranked.aggregate<{ orders: { _id: string }[] }>(pipeline))
          .filter(({ _id }) => _id === '100' || _id === '149')
          .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
          .sort(),
      ).toEqual([
        ['100', ['100']],
        ['149', ['149']],
      ]);
    });

    it('looks up each document of a range through the index on the foreign field, so the work grows with the documents found', async () => {
      const ranged = collectionFor('query_aggregation_ranged', {
        a: numberIndex('query_aggregation_ranged_a_idx', 'a'),
      });
      await seed(ranged);
      const found = 1000;
      const pipeline = [
        { $match: { a: { $gte: 1000, $lt: 1000 + found } } },
        {
          $lookup: {
            from: ordersName,
            localField: '_id',
            foreignField: '_id',
            as: 'orders',
          },
        },
      ];

      const plan = await explain(
        ranged,
        builderOf(ranged).aggregate(pipeline, ordersTarget()),
        { analyze: true },
      );

      expect(plan.indexConditions).toContain(ordersPrimaryKey);
      expect(ordersScans(plan)).toEqual([]);
      expect(
        Math.max(
          ...plan.nodes.map(
            (node) => (node['Actual Rows'] ?? 0) * (node['Actual Loops'] ?? 1),
          ),
        ),
      ).toBeLessThanOrEqual(2 * found);
      expect(
        (await ranged.aggregate<{ orders: { _id: string }[] }>(pipeline))
          .filter(({ _id }) => _id === '1000' || _id === '1999')
          .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
          .sort(),
      ).toEqual([
        ['1000', ['1000']],
        ['1999', ['1999']],
      ]);
    });

    it('estimates a lookup on a foreign field without an index at most at two reads of the other collection, so PostgreSQL does not compile it', async () => {
      const selected = collectionFor('query_aggregation_selected');
      await seed(selected);
      const pipeline = [
        {
          $match: {
            _id: {
              $in: Array.from({ length: 100 }, (_, i) => String(i + 100)),
            },
          },
        },
        {
          $lookup: {
            from: ordersName,
            localField: 'title',
            foreignField: 'label.text',
            as: 'orders',
          },
        },
      ];

      const plan = await explain(
        selected,
        builderOf(selected).aggregate(pipeline, ordersTarget()),
        { analyze: false },
      );

      const [ordersRead] = ordersScans(plan);
      expect(plan.nodes[0]!['Total Cost']).toBeLessThanOrEqual(
        2 * ordersRead!['Total Cost']!,
      );
      expect(
        (await selected.aggregate<{ orders: { _id: string }[] }>(pipeline))
          .filter(({ _id }) => _id === '100' || _id === '199')
          .map(({ _id, orders }) => [_id, orders.map(({ _id }) => _id)])
          .sort(),
      ).toEqual([
        ['100', ['100']],
        ['199', ['199']],
      ]);
    });

    it('joins the other collection once per document for $match on joined documents', async () => {
      const lookup = {
        $lookup: {
          from: ordersName,
          localField: 'ref',
          foreignField: 'title',
          as: 'orders',
        },
      };
      const joinedReads = async (pipeline: PongoAggregationStage[]) =>
        (
          await explain(
            customers,
            builderOf(customers).aggregate(pipeline, ordersTarget()),
            { analyze: false },
          )
        ).nodes.filter((node) => node['Relation Name'] === ordersName).length;

      expect(
        await joinedReads([lookup, { $match: { 'orders.status': 'active' } }]),
      ).toBe(await joinedReads([lookup]));
    });

    it('joins the other collection by _id through the primary key', async () => {
      const plan = await explain(
        customers,
        builderOf(customers).aggregate(
          [
            {
              $lookup: {
                from: ordersName,
                localField: 'orderId',
                foreignField: '_id',
                as: 'orders',
              },
            },
          ],
          ordersTarget(),
        ),
        { analyze: false },
      );
      expect(plan.indexConditions).toContain(ordersPrimaryKey);
      expect(ordersScans(plan)).toEqual([]);
    });

    it.each([
      {
        name: 'before',
        pipeline: [
          { $sort: { _id: 1 as const } },
          { $skip: 2 },
          { $limit: 2 },
          {
            $lookup: {
              from: ordersName,
              localField: '_id',
              foreignField: '_id',
              as: 'same',
            },
          },
        ],
      },
      {
        name: 'after',
        pipeline: [
          {
            $lookup: {
              from: ordersName,
              localField: '_id',
              foreignField: '_id',
              as: 'same',
            },
          },
          { $sort: { _id: 1 as const } },
          { $skip: 2 },
          { $limit: 2 },
        ],
      },
    ])(
      'pages through the primary key without sorting $name the lookup',
      async ({ pipeline }) => {
        const plan = await explain(
          orders,
          builderOf(orders).aggregate(pipeline, ordersTarget()),
          { analyze: true },
        );
        expect(plan.nodes.map((node) => node['Node Type'])).not.toContain(
          'Sort',
        );
        expect(ordersScans(plan)).toEqual([]);
        expect(plan.pagesRead).toBeLessThanOrEqual(maxPagesReadThroughIndex);
        expect(
          (await orders.aggregate(pipeline)).map(({ _id }) => _id),
        ).toEqual(['10', '100']);
      },
    );
  });
});
