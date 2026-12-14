import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { bench, group, summary } from 'mitata';
import {
  pongoSchema,
  type PongoAggregationStage,
  type PongoCollection,
  type PongoCollectionIndex,
  type PongoFilter,
} from '../core';
import {
  createBenchmarkDatabase,
  printQueryPlanTable,
  runBenchmarks,
  type BenchmarkDatabase,
  type BenchmarkDriver,
} from './helpers';

type BenchmarkDocument = {
  _id: string;
  title: string;
  label: { text: string };
  a: number;
  status: string;
  tags: string[];
  entries: { name: string; rank: number }[];
};

const defaultDocumentsCount = (driver: BenchmarkDriver) => {
  if (process.env.BENCHMARK_DOCUMENTS)
    return Number(process.env.BENCHMARK_DOCUMENTS);
  return driver === 'postgresql' ? 1_000_000 : 50_000;
};

const indexesFor = (
  driver: BenchmarkDriver,
  name: string,
): Record<string, PongoCollectionIndex> => {
  const common: Record<string, PongoCollectionIndex> = {
    title: pongoSchema.index(`${name}_title_idx`, 'title'),
    label: pongoSchema.index(`${name}_label_idx`, 'label.text'),
    status: pongoSchema.index(`${name}_status_idx`, 'status'),
  };

  if (driver === 'postgresql') {
    return {
      ...common,
      a: pongoSchema.index.custom(
        `${name}_a_idx`,
        ({ tableReference, indexReference }) =>
          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data -> 'a'))`,
      ),
      tagsSize: pongoSchema.index.custom(
        `${name}_tags_size_idx`,
        ({ tableReference, indexReference }) =>
          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN jsonb_array_length(data -> 'tags') END))`,
      ),
      document: pongoSchema.index.json(`${name}_data_idx`),
    };
  }

  return {
    ...common,
    a: pongoSchema.index(`${name}_a_idx`, 'a'),
    tagsSize: pongoSchema.index.custom(
      `${name}_tags_size_idx`,
      ({ tableReference, indexReference }) =>
        SQL`CREATE INDEX ${indexReference} ON ${tableReference} (CASE WHEN json_type(data, '$.tags') = 'array' THEN json_array_length(data, '$.tags') END)`,
    ),
  };
};

const loadDocuments = async (
  db: BenchmarkDatabase,
  collection: PongoCollection<BenchmarkDocument>,
  count: number,
) => {
  await collection.createCollection();
  const table = collection.schema.component.fullName;

  if (db.driver === 'postgresql') {
    await collection.sql.command(SQL`TRUNCATE ${table}`);
    await collection.sql.command(SQL`INSERT INTO ${table} (_id, data, _version)
      SELECT i::text, jsonb_build_object(
        '_id', i::text,
        'title', 'value-' || i,
        'label', jsonb_build_object('text', 'value-' || i),
        'a', i,
        'status', CASE WHEN i % 100 = 0 THEN 'archived' ELSE 'active' END,
        'tags', CASE WHEN i % 1000 = 0 THEN '[]'::jsonb
          ELSE jsonb_build_array('tag-' || (i % 50), 'tag-' || (i % 7)) END,
        'entries', jsonb_build_array(jsonb_build_object('name', 'entry', 'rank', i))
      ), 1
      FROM generate_series(0, ${count - 1}) AS i`);
    await collection.sql.command(SQL`VACUUM (ANALYZE) ${table}`);
    return;
  }

  const batchSize = 500;
  for (let start = 0; start < count; start += batchSize) {
    const end = Math.min(start + batchSize, count);
    const docs: BenchmarkDocument[] = Array.from(
      { length: end - start },
      (_, offset) => {
        const i = start + offset;
        return {
          _id: String(i),
          title: `value-${i}`,
          label: { text: `value-${i}` },
          a: i,
          status: i % 100 === 0 ? 'archived' : 'active',
          tags: i % 1000 === 0 ? [] : [`tag-${i % 50}`, `tag-${i % 7}`],
          entries: [{ name: 'entry', rank: i }],
        };
      },
    );
    await collection.insertMany(docs, { skipCache: true });
  }
  await collection.sql.command(SQL`ANALYZE ${table}`);
};

const queriesFor = (
  middle: number,
): ReadonlyArray<{
  name: string;
  filter: PongoFilter<BenchmarkDocument>;
}> => {
  const values = (count: number) =>
    Array.from({ length: count }, (_, i) => middle + i * 997);

  return [
    { name: 'string equality', filter: { title: `value-${middle}` } },
    {
      name: 'nested string equality',
      filter: {
        'label.text': `value-${middle}`,
      } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'string membership',
      filter: { title: { $in: values(10).map((value) => `value-${value}`) } },
    },
    {
      name: 'string range',
      filter: {
        title: { $gte: `value-${middle}`, $lt: `value-${middle + 10}` },
      },
    },
    { name: 'number equality', filter: { a: middle } },
    { name: 'number membership', filter: { a: { $in: values(10) } } },
    {
      name: 'number range',
      filter: { a: { $gte: middle, $lt: middle + 100 } },
    },
    {
      name: 'embedded document in an array',
      filter: { entries: { $eq: { name: 'entry', rank: middle } } },
    },
    {
      name: 'element match',
      filter: { entries: { $elemMatch: { rank: middle } } },
    },
    { name: 'empty array size', filter: { tags: { $size: 0 } } },
    {
      name: 'array containing many values (no match)',
      filter: {
        tags: { $all: Array.from({ length: 21 }, (_, i) => `tag-${i}`) },
      },
    },
    {
      name: 'rare value negation (1% match)',
      filter: { status: { $ne: 'active' } },
    },
    {
      name: 'array position equality',
      filter: { 'entries.0.rank': middle } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'array position range',
      filter: {
        'entries.0.rank': { $gte: middle, $lt: middle + 100 },
      } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'array position membership',
      filter: {
        'entries.0.rank': { $in: values(10) },
      } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'array position negation (no match)',
      filter: {
        'entries.0.name': { $ne: 'entry' },
      } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'array position null (no match)',
      filter: { 'entries.0.rank': null } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'array position size (no match)',
      filter: {
        'entries.0': { $size: 2 },
      } as PongoFilter<BenchmarkDocument>,
    },
    {
      name: 'scalar array position equality (no match)',
      filter: { 'tags.0': 'tag-none' } as PongoFilter<BenchmarkDocument>,
    },
  ];
};

const aggregationsFor = (
  middle: number,
): ReadonlyArray<{
  name: string;
  pipeline: (from: string) => PongoAggregationStage[];
}> => {
  const range = { $match: { a: { $gte: middle, $lt: middle + 100 } } };
  const byTitle = (from: string): PongoAggregationStage => ({
    $lookup: { from, localField: 'title', foreignField: 'title', as: 'same' },
  });
  const byId = (from: string): PongoAggregationStage => ({
    $lookup: { from, localField: '_id', foreignField: '_id', as: 'same' },
  });

  return [
    {
      name: '$lookup by a field after $match',
      pipeline: (from) => [range, byTitle(from)],
    },
    {
      name: '$lookup by _id after $sort and $limit',
      pipeline: (from) => [{ $sort: { _id: 1 } }, { $limit: 10 }, byId(from)],
    },
    {
      name: '$lookup by _id after $match of 1000 documents',
      pipeline: (from) => [
        { $match: { a: { $gte: middle, $lt: middle + 1000 } } },
        byId(from),
      ],
    },
    {
      name: '$lookup by _id after $sort, $skip and $limit',
      pipeline: (from) => [
        { $sort: { _id: 1 } },
        { $skip: 10_000 },
        { $limit: 10 },
        byId(from),
      ],
    },
    {
      name: '$lookup by _id after $sort by a field and $limit',
      pipeline: (from) => [{ $sort: { a: -1 } }, { $limit: 10 }, byId(from)],
    },
    {
      name: '$match by joined documents',
      pipeline: (from) => [
        range,
        byTitle(from),
        { $match: { 'same.status': 'archived' } },
      ],
    },
    {
      name: '$match by joined _version',
      pipeline: (from) => [
        range,
        byTitle(from),
        { $match: { 'same._version': 1n } },
      ],
    },
  ];
};

const lookupTargetsOf = (collection: PongoCollection<BenchmarkDocument>) =>
  new Map([
    [
      collection.collectionName,
      {
        tableReference: collection.schema.component.fullName,
        collection: collection.schema.component,
      },
    ],
  ]);

export const runFilterBenchmarks = async (
  drivers: readonly BenchmarkDriver[],
) => {
  const databases: BenchmarkDatabase[] = [];

  try {
    for (const driver of drivers) {
      const db = await createBenchmarkDatabase(driver);
      databases.push(db);

      const documentsCount = defaultDocumentsCount(driver);
      const middle = Math.floor(documentsCount / 2);
      const plainName = `bench_documents_${driver}_plain`;
      const indexedName = `bench_documents_${driver}_indexed`;

      const plain = db.client.db().collection<BenchmarkDocument>(plainName);
      const indexed = db.client
        .db()
        .collection<BenchmarkDocument>(indexedName, {
          definition: pongoSchema.collection<BenchmarkDocument>(indexedName, {
            indexes: indexesFor(driver, indexedName),
          }),
        });

      console.log(
        `Loading ${documentsCount.toLocaleString()} documents into ${db.label}...`,
      );
      await loadDocuments(db, plain, documentsCount);
      await loadDocuments(db, indexed, documentsCount);

      const queries = queriesFor(middle);

      console.log(`\n${db.label} query plans`);
      for (const { name, filter } of queries) {
        const matched = (await indexed.find(filter)).length;
        printQueryPlanTable(
          `${db.label} ${name}: ${JSONSerializer.serialize(filter)} (${matched} documents)`,
          [
            {
              name: 'no index',
              plan: await db.explainQuery(db.sqlBuilderFor(plain).find(filter)),
            },
            {
              name: 'indexed',
              plan: await db.explainQuery(
                db.sqlBuilderFor(indexed).find(filter),
              ),
            },
          ],
        );
      }

      for (const { name, filter } of queries)
        group(`${db.label} ${name}`, () => {
          summary(() => {
            bench(`${db.label} ${name} (no index)`, () => plain.find(filter));
            bench(`${db.label} ${name} (indexed)`, () => indexed.find(filter));
          });
        });

      if (!('aggregate' in plain)) {
        console.log(
          `\n${db.label}: this version has no aggregate, skipping the aggregation benchmarks`,
        );
        continue;
      }

      const aggregations = aggregationsFor(middle);

      for (const { name, pipeline } of aggregations) {
        const matched = (
          await indexed.aggregate(pipeline(indexed.collectionName))
        ).length;
        printQueryPlanTable(
          `${db.label} ${name}: ${JSONSerializer.serialize(pipeline('<self>'))} (${matched} documents)`,
          [
            {
              name: 'no index',
              plan: await db.explainQuery(
                db
                  .sqlBuilderFor(plain)
                  .aggregate(
                    pipeline(plain.collectionName),
                    lookupTargetsOf(plain),
                  ),
              ),
            },
            {
              name: 'indexed',
              plan: await db.explainQuery(
                db
                  .sqlBuilderFor(indexed)
                  .aggregate(
                    pipeline(indexed.collectionName),
                    lookupTargetsOf(indexed),
                  ),
              ),
            },
          ],
        );
      }

      for (const { name, pipeline } of aggregations)
        group(`${db.label} ${name}`, () => {
          summary(() => {
            bench(`${db.label} ${name} (no index)`, () =>
              plain.aggregate(pipeline(plain.collectionName)),
            );
            bench(`${db.label} ${name} (indexed)`, () =>
              indexed.aggregate(pipeline(indexed.collectionName)),
            );
          });
        });
    }

    await runBenchmarks();
  } finally {
    for (const db of databases) await db.close();
  }
};
