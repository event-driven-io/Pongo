import {
  JSONSerializer,
  SQL,
  flattenQueryPlanNodes,
  type SQLQueryPlanNode,
} from '@event-driven-io/dumbo';
import { SQLiteConnectionString } from '@event-driven-io/dumbo/sqlite3';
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
import { sqliteSQLBuilder } from '../core';
import { sqlite3Driver } from '.';

type Document = {
  _id: string;
  ref?: string;
  orderId?: string;
  title?: string;
  label?: { text: string | string[] };
  a?: number | number[] | null;
  nested?: { a: number | number[] };
  tags?: string[];
  entries?: { name: string; rank: number }[];
};

type QueryIndexCase = {
  query: string;
  filter: PongoFilter<Document>;
  index: string | readonly string[];
  matches: string[];
};

const documentsCount = 20_000;

const unusedValues = (count: number) =>
  Array.from({ length: count }, (_, i) => i + 1_000_000);

const queries: QueryIndexCase[] = [
  {
    query: 'number equality',
    filter: { a: 10000 },
    index: 'a',
    matches: ['10000'],
  },
  {
    query: 'number equality matching an array element',
    filter: { a: 20000 },
    index: 'a',
    matches: ['array'],
  },
  {
    query: 'array equality',
    filter: { a: [20000] },
    index: 'a',
    matches: ['array'],
  },
  {
    query: 'null equality matching null and missing fields',
    filter: { a: null },
    index: 'a',
    matches: ['missing', 'null'],
  },
  {
    query: 'number membership',
    filter: { a: { $in: [10000, 20000] } },
    index: 'a',
    matches: ['10000', 'array'],
  },
  {
    query: 'number membership with 64 values',
    filter: { a: { $in: [10000, 20000, ...unusedValues(62)] } },
    index: 'a',
    matches: ['10000', 'array'],
  },
  {
    query: 'number membership with 65 values',
    filter: { a: { $in: [10000, 20000, ...unusedValues(63)] } },
    index: 'a',
    matches: ['10000', 'array'],
  },
  {
    query: 'number membership with 3000 values',
    filter: { a: { $in: [10000, 20000, ...unusedValues(2998)] } },
    index: 'a',
    matches: ['10000', 'array'],
  },
  {
    query: 'number greater than',
    filter: { a: { $gt: 19998 } },
    index: 'a',
    matches: ['19999', 'array'],
  },
  {
    query: 'number greater than or equal',
    filter: { a: { $gte: 19999 } },
    index: 'a',
    matches: ['19999', 'array'],
  },
  {
    query: 'number less than',
    filter: { a: { $lt: 1 } },
    index: 'a',
    matches: ['0'],
  },
  {
    query: 'number less than or equal',
    filter: { a: { $lte: 0 } },
    index: 'a',
    matches: ['0'],
  },
  {
    query: 'number range',
    filter: { a: { $gte: 10000, $lt: 10002 } },
    index: 'a',
    matches: ['10000', '10001'],
  },
  {
    query: 'or of number equalities',
    filter: { $or: [{ a: 10000 }, { a: 20000 }] },
    index: 'a',
    matches: ['10000', 'array'],
  },
  {
    query: 'number equality with a negation',
    filter: { a: 10000, $nor: [{ tags: 'target' }] },
    index: 'a',
    matches: ['10000'],
  },
  {
    query: 'number equality with all',
    filter: { a: 10001, tags: { $all: ['tag-10001'] } },
    index: 'a',
    matches: ['10001'],
  },
  {
    query: 'number equality with element match',
    filter: { a: 10000, entries: { $elemMatch: { rank: 10000 } } },
    index: 'a',
    matches: ['10000'],
  },
  {
    query: 'number equality with size',
    filter: { a: 10001, tags: { $size: 2 } },
    index: 'a',
    matches: ['10001'],
  },
  {
    query: 'all with 1000 values',
    filter: { a: { $all: Array.from({ length: 1000 }, (_, i) => i) } },
    index: 'a',
    matches: [],
  },
  {
    query: 'nested number equality',
    filter: { nested: { a: 10000 } },
    index: ['nested', 'a'],
    matches: ['10000'],
  },
  {
    query: 'nested number equality matching an array element',
    filter: { nested: { a: 20000 } },
    index: ['nested', 'a'],
    matches: ['array'],
  },
  {
    query: 'nested number membership with 3000 values',
    filter: {
      'nested.a': { $in: [10000, 20000, ...unusedValues(2998)] },
    } as PongoFilter<Document>,
    index: ['nested', 'a'],
    matches: ['10000', 'array'],
  },
  {
    query: 'nested number membership',
    filter: { 'nested.a': { $in: [10000, 20000] } } as PongoFilter<Document>,
    index: ['nested', 'a'],
    matches: ['10000', 'array'],
  },
  {
    query: 'nested number range',
    filter: { 'nested.a': { $gt: 19998 } } as PongoFilter<Document>,
    index: ['nested', 'a'],
    matches: ['19999', 'array'],
  },
  {
    query: 'string equality',
    filter: { title: 'value-10000' },
    index: 'title',
    matches: ['10000'],
  },
  {
    query: 'nested string equality',
    filter: { 'label.text': 'value-10000' } as PongoFilter<Document>,
    index: ['label', 'text'],
    matches: ['10000'],
  },
  {
    query: 'nested string equality matching an array element',
    filter: { 'label.text': 'value-20000' } as PongoFilter<Document>,
    index: ['label', 'text'],
    matches: ['array'],
  },
  {
    query: 'string membership',
    filter: { title: { $in: ['value-10000', 'value-10001'] } },
    index: 'title',
    matches: ['10000', '10001'],
  },
  {
    query: 'string range',
    filter: { title: { $gte: 'value-10000', $lt: 'value-10002' } },
    index: 'title',
    matches: ['10000', '10001'],
  },
  {
    query: 'nested string greater than',
    filter: { 'label.text': { $gt: 'value-9998' } } as PongoFilter<Document>,
    index: ['label', 'text'],
    matches: ['9999'],
  },
];

const unservedQueries: { query: string; filter: PongoFilter<Document> }[] = [
  { query: 'array element membership', filter: { tags: { $in: ['target'] } } },
  { query: 'all', filter: { tags: { $all: ['target'] } } },
  {
    query: 'embedded document equality in an array',
    filter: { entries: { $eq: { name: 'target', rank: 20000 } } },
  },
  {
    query: 'element match',
    filter: { entries: { $elemMatch: { rank: 20000 } } },
  },
  { query: 'size', filter: { tags: { $size: 0 } } },
  { query: 'not equal', filter: { a: { $ne: 1 } } },
  { query: 'not in', filter: { a: { $nin: [1] } } },
  { query: 'nor', filter: { $nor: [{ a: 1 }] } },
];

const filteredOperations = (
  builder: PongoCollectionSQLBuilder,
  filter: PongoFilter<Document>,
): Record<string, SQL> => ({
  findOne: builder.findOne(filter),
  countDocuments: builder.countDocuments(filter),
  updateOne: builder.updateOne(filter, { $set: { title: 'updated' } }),
  updateMany: builder.updateMany(filter, { $set: { title: 'updated' } }),
  replaceOne: builder.replaceOne(filter, { title: 'replaced' }),
  deleteOne: builder.deleteOne(filter),
  deleteMany: builder.deleteMany(filter),
});

describe('SQLite queries with the index they need', () => {
  let client: PongoClient;
  let withoutIndex: PongoCollection<Document>;

  const collectionFor = (
    name: string,
    indexes: Record<string, PongoCollectionIndex> = {},
  ): PongoCollection<Document> =>
    client.db().collection<Document>(name, {
      definition: pongoSchema.collection<Document>(name, { indexes }),
    });

  const seed = async (collection: PongoCollection<Document>) => {
    for (let start = 0; start < documentsCount; start += 1000)
      await collection.insertMany(
        Array.from({ length: 1000 }, (_, offset) => {
          const i = start + offset;
          return {
            _id: String(i),
            title: `value-${i}`,
            label: { text: `value-${i}` },
            a: i,
            nested: { a: i },
            tags: i % 1000 === 0 ? [] : [`tag-${i}`, 'common'],
            entries: [{ name: 'entry', rank: i }],
          };
        }),
      );
    await collection.insertMany([
      {
        _id: 'array',
        title: 'value-20000',
        label: { text: ['value-20000'] },
        a: [20000],
        nested: { a: [20000] },
        tags: ['target'],
        entries: [{ name: 'target', rank: 20000 }],
      },
      { _id: 'missing', tags: [] },
      { _id: 'null', a: null, tags: [] },
    ]);
    await collection.sql.command(
      SQL`ANALYZE ${collection.schema.component.fullName}`,
    );
  };

  const planOf = async (collection: PongoCollection<Document>, sql: SQL) =>
    (await collection.sql.explain(sql)).lines.join('\n');

  const builderOf = (collection: PongoCollection<Document>) =>
    sqliteSQLBuilder(collection.schema.component, JSONSerializer);

  const idsOf = async (
    collection: PongoCollection<Document>,
    filter: PongoFilter<Document>,
  ) => (await collection.find(filter)).map(({ _id }) => _id).sort();

  beforeAll(async () => {
    client = pongoClient({
      driver: sqlite3Driver,
      connectionString: SQLiteConnectionString(':memory:'),
    });
    withoutIndex = collectionFor('query_without_index');
    await seed(withoutIndex);
  });

  afterAll(() => client?.close());

  describe.each(queries.map((query, position) => ({ ...query, position })))(
    '$query',
    ({ position, filter, index, matches }) => {
      const name = `query_index_${position}`;
      const indexName = `${name}_idx`;
      let withIndex: PongoCollection<Document>;

      beforeAll(async () => {
        withIndex = collectionFor(name, {
          index: pongoSchema.index(indexName, index),
        });
        await seed(withIndex);
      });

      it('returns the same documents with and without the index', async () => {
        expect(await idsOf(withoutIndex, filter)).toEqual(matches);
        expect(await idsOf(withIndex, filter)).toEqual(matches);
      });

      it('searches the index for every filtered operation', async () => {
        for (const [operation, sql] of Object.entries({
          find: builderOf(withIndex).find(filter),
          ...filteredOperations(builderOf(withIndex), filter),
        })) {
          const plan = await planOf(withIndex, sql);
          expect(plan, operation).toMatch(
            new RegExp(`SEARCH .* USING (?:COVERING )?INDEX ${indexName}`),
          );
          expect(plan, operation).not.toContain(`SCAN ${name}`);
        }
      });

      it('scans the whole table without the index', async () => {
        expect(
          await planOf(withoutIndex, builderOf(withoutIndex).find(filter)),
        ).toContain('SCAN query_without_index');
      });
    },
  );

  describe('queries an index cannot serve', () => {
    let withIndex: PongoCollection<Document>;

    beforeAll(async () => {
      withIndex = collectionFor('query_unserved', {
        a: pongoSchema.index('query_unserved_a_idx', 'a'),
        document: pongoSchema.index.json('query_unserved_data_idx'),
      });
      await seed(withIndex);
    });

    it.each(unservedQueries)(
      '$query scans the whole table even with the index',
      async ({ filter }) => {
        expect(
          await planOf(withIndex, builderOf(withIndex).find(filter)),
        ).toContain('SCAN query_unserved');
      },
    );
  });

  describe('primary key', () => {
    const primaryKey = 'sqlite_autoindex_query_without_index_1';

    it('finds a document by id through the primary key', async () => {
      const plan = await planOf(
        withoutIndex,
        builderOf(withoutIndex).find({ _id: '10000' }),
      );
      expect(plan).toContain(primaryKey);
      expect(plan).not.toContain('SCAN query_without_index');
    });

    it.each([
      {
        name: 'replacement',
        sql: (builder: PongoCollectionSQLBuilder) =>
          builder.replaceMany([{ _id: '10000', title: 'replaced' }]),
      },
      {
        name: 'versioned replacement',
        sql: (builder: PongoCollectionSQLBuilder) =>
          builder.replaceMany([
            { _id: '10000', _version: 1n, title: 'replaced' },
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
      const plan = await planOf(withoutIndex, sql(builderOf(withoutIndex)));
      expect(plan).toContain(primaryKey);
      expect(plan).not.toContain('SCAN query_without_index');
    });
  });

  describe('sorting by a number', () => {
    let withIndex: PongoCollection<Document>;

    beforeAll(async () => {
      withIndex = collectionFor('query_index_sorting', {
        a: pongoSchema.index('query_index_sorting_a_idx', 'a'),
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
        const plan = await planOf(
          withIndex,
          builderOf(withIndex).find({}, options),
        );
        expect(plan).toContain('query_index_sorting_a_idx');
        expect(plan).not.toContain('USE TEMP B-TREE');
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
        const plan = await planOf(
          withIndex,
          builderOf(withIndex).aggregate(pipeline, new Map()),
        );
        expect(plan).toContain('query_index_sorting_a_idx');
        expect(plan).not.toContain('USE TEMP B-TREE');
        expect(
          (await withIndex.aggregate(pipeline)).map(({ _id }) => _id),
        ).toEqual(ids);
      },
    );
  });

  it('builds large membership lists without scanning the list for each result', async () => {
    const collection = client
      .db()
      .collection<{ a: number }>('query_large_membership');
    await collection.insertMany(
      Array.from({ length: 3000 }, (_, a) => ({ a })),
    );
    const filter = { a: { $in: Array.from({ length: 3000 }, (_, a) => a) } };
    const plan = await collection.sql.explain(
      sqliteSQLBuilder(collection.schema.component, JSONSerializer).find(
        filter,
      ),
    );
    expect(Number(await collection.countDocuments(filter))).toBe(3000);
    expect(
      (plan.lines.join('\n').match(/CORRELATED SCALAR SUBQUERY/g) ?? []).length,
    ).toBeLessThanOrEqual(1);
  });

  describe('aggregation', () => {
    const ordersName = 'query_aggregation_orders';
    const titleIndex = 'query_aggregation_orders_title_idx';
    const ordersPrimaryKey = 'sqlite_autoindex_query_aggregation_orders_1';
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
    });

    const scansSource = /SCAN stage_0\b/;
    const scansJoined = /SCAN stage_\d+_from\b/;

    it('filters a leading $match through the index', async () => {
      const plan = await planOf(
        orders,
        builderOf(orders).aggregate(
          [{ $match: { title: 'value-10' } }],
          new Map(),
        ),
      );
      expect(plan).toMatch(
        new RegExp(`SEARCH .* USING (?:COVERING )?INDEX ${titleIndex}`),
      );
      expect(plan).not.toMatch(scansSource);
    });

    it('filters $match after $lookup through the index when it does not use the joined field', async () => {
      const plan = await planOf(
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
      );
      expect(plan).toMatch(
        new RegExp(`SEARCH .* USING (?:COVERING )?INDEX ${titleIndex}`),
      );
      expect(plan).not.toMatch(scansSource);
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
      const plan = await planOf(
        customers,
        builderOf(customers).aggregate(pipeline, ordersTarget()),
      );
      expect(plan).toMatch(
        new RegExp(`SEARCH .* USING (?:COVERING )?INDEX ${titleIndex}`),
      );
      expect(plan).not.toMatch(scansJoined);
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
      const scansPerDocument = (nodes: SQLQueryPlanNode[]) =>
        flattenQueryPlanNodes(
          nodes
            .filter(({ operation }) => operation.startsWith('CORRELATED'))
            .flatMap(({ plans }) => plans ?? []),
        ).filter(
          ({ operation, relation }) =>
            operation === 'SCAN' && /^stage_\d+_from$/.test(relation ?? ''),
        );

      const plan = await unindexedCustomers.sql.explain(
        builderOf(unindexedCustomers).aggregate(pipeline, ordersTarget()),
      );

      expect(
        scansPerDocument(flattenQueryPlanNodes(plan.nodes)).map(
          ({ detail }) => detail,
        ),
      ).toEqual([]);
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
          (
            await planOf(
              customers,
              builderOf(customers).aggregate(pipeline, ordersTarget()),
            )
          ).match(/(?:SEARCH|SCAN) stage_\d+_from\b/g) ?? []
        ).length;

      expect(
        await joinedReads([lookup, { $match: { 'orders.tags': 'common' } }]),
      ).toBe(await joinedReads([lookup]));
    });

    it('joins the other collection by _id through the primary key', async () => {
      const plan = await planOf(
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
      );
      expect(plan).toContain(ordersPrimaryKey);
      expect(plan).not.toMatch(scansJoined);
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
        const plan = await planOf(
          orders,
          builderOf(orders).aggregate(pipeline, ordersTarget()),
        );
        expect(plan).toContain(ordersPrimaryKey);
        expect(plan).not.toMatch(scansJoined);
        expect(plan).not.toContain('USE TEMP B-TREE');
        expect(
          (await orders.aggregate(pipeline)).map(({ _id }) => _id),
        ).toEqual(['10', '100']);
      },
    );
  });
});
