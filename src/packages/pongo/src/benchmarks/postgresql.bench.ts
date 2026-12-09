import 'dotenv/config';

import { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { bench, group, run, summary } from 'mitata';
import {
  pongoClient,
  pongoSchema,
  type PongoCollection,
  type PongoFilter,
} from '../core';
import { postgresSQLBuilder } from '../storage/postgresql/core';
import { pgDriver } from '../storage/postgresql/pg';

type BenchmarkDocument = {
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
  Plans?: QueryPlan[];
};

type AnalyzedQuery = {
  Plan: QueryPlan & {
    'Shared Hit Blocks': number;
    'Shared Read Blocks': number;
  };
  'Execution Time': number;
};

const documentsCount = Number(process.env.BENCHMARK_DOCUMENTS ?? 1_000_000);
const middle = Math.floor(documentsCount / 2);

let postgres: StartedPostgreSqlContainer | undefined;

if (!process.env.BENCHMARK_POSTGRESQL_CONNECTION_STRING)
  postgres = await new PostgreSqlContainer('postgres:18.0').start();

const connectionString =
  process.env.BENCHMARK_POSTGRESQL_CONNECTION_STRING ??
  postgres!.getConnectionUri();

const client = pongoClient({ driver: pgDriver, connectionString });

const plainName = 'bench_documents_plain';
const indexedName = 'bench_documents_indexed';

const plain = client.db().collection<BenchmarkDocument>(plainName);

const indexed = client.db().collection<BenchmarkDocument>(indexedName, {
  definition: pongoSchema.collection<BenchmarkDocument>(indexedName, {
    indexes: {
      title: pongoSchema.index(`${indexedName}_title_idx`, 'title'),
      label: pongoSchema.index(`${indexedName}_label_idx`, 'label.text'),
      status: pongoSchema.index(`${indexedName}_status_idx`, 'status'),
      a: pongoSchema.index.custom(
        `${indexedName}_a_idx`,
        ({ tableReference, indexReference }) =>
          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((data -> 'a'))`,
      ),
      tagsSize: pongoSchema.index.custom(
        `${indexedName}_tags_size_idx`,
        ({ tableReference, indexReference }) =>
          SQL`CREATE INDEX ${indexReference} ON ${tableReference} ((CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN jsonb_array_length(data -> 'tags') END))`,
      ),
      document: pongoSchema.index.json(`${indexedName}_data_idx`),
    },
  }),
});

const load = async (collection: PongoCollection<BenchmarkDocument>) => {
  const table = collection.schema.component.fullName;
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
    FROM generate_series(0, ${documentsCount - 1}) AS i`);
  await collection.sql.command(SQL`VACUUM (ANALYZE) ${table}`);
};

console.log(`Loading ${documentsCount.toLocaleString()} documents`);
await load(plain);
await load(indexed);

const values = (count: number) =>
  Array.from({ length: count }, (_, i) => middle + i * 997);

const queries: ReadonlyArray<{
  name: string;
  filter: PongoFilter<BenchmarkDocument>;
}> = [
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
    filter: { title: { $gte: `value-${middle}`, $lt: `value-${middle + 10}` } },
  },
  { name: 'number equality', filter: { a: middle } },
  { name: 'number membership', filter: { a: { $in: values(10) } } },
  { name: 'number range', filter: { a: { $gte: middle, $lt: middle + 100 } } },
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
    name: 'rare value negation (1% match)',
    filter: { status: { $ne: 'active' } },
  },
];

const describePlan = (plan: QueryPlan): string[] => [
  plan['Index Name']
    ? `${plan['Node Type']} (${plan['Index Name']})`
    : plan['Node Type'],
  ...(plan.Plans?.flatMap(describePlan) ?? []),
];

const analyze = async (
  collection: PongoCollection<BenchmarkDocument>,
  filter: PongoFilter<BenchmarkDocument>,
) => {
  const builder = postgresSQLBuilder(
    collection.schema.component,
    JSONSerializer,
  );
  const [row] = await collection.sql.query<{
    'QUERY PLAN': AnalyzedQuery[];
  }>(SQL`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${builder.find(filter)}`);
  const { Plan: plan, 'Execution Time': executionTime } =
    row!['QUERY PLAN'][0]!;
  return {
    plan: describePlan(plan).join(' > '),
    buffers: plan['Shared Hit Blocks'] + plan['Shared Read Blocks'],
    executionTime,
  };
};

console.log('\nquery plans');
for (const { name, filter } of queries) {
  const matched = (await indexed.find(filter)).length;
  console.log(`\n${name}: ${JSON.stringify(filter)} (${matched} documents)`);
  for (const [variant, collection] of [
    ['no index', plain],
    ['indexed', indexed],
  ] as const) {
    const { plan, buffers, executionTime } = await analyze(collection, filter);
    console.log(
      `  ${variant.padEnd(8)} ${executionTime.toFixed(2).padStart(10)} ms ${buffers.toLocaleString().padStart(9)} buffers  ${plan}`,
    );
  }
}

for (const { name, filter } of queries)
  group(name, () => {
    summary(() => {
      bench(`${name} (no index)`, () => plain.find(filter));
      bench(`${name} (indexed)`, () => indexed.find(filter));
    });
  });

const results = await run();

const rows = results.benchmarks.flatMap((trial) =>
  trial.runs
    .filter((r) => r.stats !== undefined)
    .map((r) => ({
      name: r.name,
      opsPerSec: Math.round(1e9 / r.stats.avg),
    })),
);

const nameWidth = Math.max(...rows.map((r) => r.name.length));
console.log('\nops/sec');
console.log('-'.repeat(nameWidth + 20));
for (const { name, opsPerSec } of rows)
  console.log(
    `${name.padEnd(nameWidth)}  ${opsPerSec.toLocaleString().padStart(12)} ops/sec`,
  );

await client.close();
if (postgres) await postgres.stop();
