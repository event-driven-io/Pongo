import { SQL } from '@event-driven-io/dumbo';
import { bench, group, summary } from 'mitata';
import {
  pongoSchema,
  type PongoClient,
  type PongoCollection,
  type WithoutId,
} from '../core';
import {
  createBenchmarkDatabase,
  parseBenchmarkDrivers,
  printQueryPlanTable,
  runBenchmarks,
  type BenchmarkDatabase,
  type BenchmarkDriver,
} from './helpers';

type BenchmarkUser = {
  _id: string;
  email: string;
  name: string;
  age: number;
};

type CollectionPair = {
  plain: PongoCollection<BenchmarkUser>;
  indexed: PongoCollection<BenchmarkUser>;
};

const documentsCountFor = (driver: BenchmarkDriver) => {
  if (process.env.BENCHMARK_DOCUMENTS)
    return Number(process.env.BENCHMARK_DOCUMENTS);
  return driver === 'postgresql' ? 50_000 : 10_000;
};

const emailOf = (id: string | number) => `user-${id}@example.com`;

const userPayload = (
  id: string | number,
  name = `User ${id}`,
  age = 31,
): WithoutId<BenchmarkUser> => ({
  email: emailOf(id),
  name,
  age,
});

const createUserCollections = (
  client: PongoClient,
  prefix: string,
): CollectionPair => {
  const plainName = `${prefix}_plain`;
  const indexedName = `${prefix}_indexed`;

  return {
    plain: client.db().collection<BenchmarkUser>(plainName),
    indexed: client.db().collection<BenchmarkUser>(indexedName, {
      definition: pongoSchema.collection<BenchmarkUser>(indexedName, {
        indexes: {
          email: pongoSchema.index(`${indexedName}_email_idx`, 'email'),
        },
      }),
    }),
  };
};

const loadUsers = async (
  db: BenchmarkDatabase,
  collection: PongoCollection<BenchmarkUser>,
  count: number,
) => {
  await collection.createCollection();
  const table = collection.schema.component.fullName;

  if (db.driver === 'postgresql') {
    await collection.sql.command(SQL`TRUNCATE ${table}`);
    await collection.sql.command(SQL`INSERT INTO ${table} (_id, data, _version)
      SELECT i::text, jsonb_build_object(
        '_id', i::text,
        'email', 'user-' || i || '@example.com',
        'name', 'User ' || i,
        'age', 20 + (i % 50)
      ), 1
      FROM generate_series(0, ${count - 1}) AS i`);
    await collection.sql.command(SQL`VACUUM (ANALYZE) ${table}`);
    return;
  }

  const batchSize = 500;
  for (let start = 0; start < count; start += batchSize) {
    const end = Math.min(start + batchSize, count);
    const docs = Array.from({ length: end - start }, (_, offset) => {
      const i = start + offset;
      return { _id: String(i), ...userPayload(i, `User ${i}`, 20 + (i % 50)) };
    });
    await collection.insertMany(docs, { skipCache: true });
  }
  await collection.sql.command(SQL`ANALYZE ${table}`);
};

const analyzeUpserts = async (
  db: BenchmarkDatabase,
  { plain, indexed }: CollectionPair,
  targetId: number,
) => {
  const plainBuilder = db.sqlBuilderFor(plain);
  const indexedBuilder = db.sqlBuilderFor(indexed);
  const email = emailOf(targetId);
  const payload = userPayload(targetId, 'Updated', 35);

  const cases = [
    {
      name: 'insertOrReplace by _id (existing)',
      collection: indexed,
      query: indexedBuilder.insertOrReplace([
        { _id: String(targetId), ...payload },
      ]),
    },
    {
      name: 'replaceOrInsertOne by email (indexed, existing)',
      collection: indexed,
      query: indexedBuilder.replaceOrInsertOne<BenchmarkUser>(
        { email },
        payload,
        'explain-new-indexed',
      ),
    },
    {
      name: 'replaceOrInsertOne by email (no index, existing)',
      collection: plain,
      query: plainBuilder.replaceOrInsertOne<BenchmarkUser>(
        { email },
        payload,
        'explain-new-plain',
      ),
    },
  ];

  const entries = [];
  for (const { name, collection, query } of cases) {
    entries.push({
      name,
      plan: await db.explainQuery(collection, query),
    });
  }

  printQueryPlanTable(`${db.label} upsert query plans`, entries);
};

const registerUpsertBenchmarks = (
  label: string,
  { plain, indexed }: CollectionPair,
  targetId: number,
) => {
  const id = String(targetId);
  const email = emailOf(targetId);
  const updatePayload = userPayload(targetId, 'Updated', 31);
  const options = { upsert: true, skipCache: true };
  let seq = 0;

  group(`${label} replaceOne upsert (update existing)`, () => {
    summary(() => {
      bench(`${label} by _id (fast path)`, () =>
        indexed.replaceOne({ _id: id }, updatePayload, options),
      );
      bench(`${label} by non-_id (indexed)`, () =>
        indexed.replaceOne({ email }, updatePayload, options),
      );
      bench(`${label} by non-_id (no index)`, () =>
        plain.replaceOne({ email }, updatePayload, options),
      );
    });
  });

  group(`${label} replaceOne upsert (insert new)`, () => {
    summary(() => {
      bench(`${label} insert by _id (fast path)`, () => {
        const newId = `new-id-${++seq}`;
        return indexed.replaceOne(
          { _id: newId },
          userPayload(newId, 'New', 22),
          options,
        );
      });
      bench(`${label} insert by non-_id (indexed)`, () => {
        const newId = `new-idx-${++seq}`;
        return indexed.replaceOne(
          { email: emailOf(newId) },
          userPayload(newId, 'New', 22),
          options,
        );
      });
    });
  });

  group(`${label} replaceMany upsert (10 docs: 5 existing + 5 new)`, () => {
    bench(`${label} replaceMany batch 10`, () => {
      const batch = ++seq;
      const docs: BenchmarkUser[] = [
        ...Array.from({ length: 5 }, (_, i) => ({
          _id: String(targetId + i),
          ...userPayload(targetId + i, 'BatchUpdated', 40),
        })),
        ...Array.from({ length: 5 }, (_, i) => {
          const newId = `batch-${batch}-${i}`;
          return { _id: newId, ...userPayload(newId, 'BatchNew', 20) };
        }),
      ];
      return indexed.replaceMany(docs, options);
    });
  });
};

const drivers = parseBenchmarkDrivers(['postgresql', 'sqlite']);
const databases: BenchmarkDatabase[] = [];

try {
  for (const driver of drivers) {
    const db = await createBenchmarkDatabase(driver);
    databases.push(db);

    const documentsCount = documentsCountFor(driver);
    const targetId = Math.floor(documentsCount / 2);
    const collections = createUserCollections(
      db.client,
      `bench_upsert_${driver}`,
    );

    console.log(
      `Loading ${documentsCount.toLocaleString()} documents into ${db.label}...`,
    );
    await loadUsers(db, collections.plain, documentsCount);
    await loadUsers(db, collections.indexed, documentsCount);

    await analyzeUpserts(db, collections, targetId);
    registerUpsertBenchmarks(db.label, collections, targetId);
  }

  await runBenchmarks();
} finally {
  for (const db of databases) await db.close();
}
