import {
  JSONSerializer,
  PendingMigrationsError,
  runSQLMigrations,
  SQL,
} from '@event-driven-io/dumbo';
import { pgPool, type PgPool } from '@event-driven-io/dumbo/pg';
import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  pongoClient,
  pongoSchema,
  type PongoClient,
  type PongoCollection,
  type PongoCollectionSQLBuilder,
  type PongoFilter,
} from '../../../../core';
import {
  filterIndexingQuery,
  filteredOperations,
  seedFilterIndexingCollection,
  type FilterIndexDocument,
} from '../../../filterIndexing.cases';
import { postgresSQLBuilder } from '../../core';
import { pgDriver } from '..';

describe('upgrading PostgreSQL path indexes', () => {
  const tableName = 'existing_path_indexes';
  const definition = pongoSchema.collection<FilterIndexDocument>(tableName, {
    indexes: {
      a: pongoSchema.index('existing_a_idx', 'a'),
      nested: pongoSchema.index('existing_nested_idx', ['nested', 'a']),
      label: pongoSchema.index('existing_label_idx', ['label', 'text']),
      k: pongoSchema.index.unique('existing_k_uq', 'k'),
    },
  });
  let database: SharedPostgreSQLDatabase;
  let pool: PgPool;
  let client: PongoClient;
  let collection: PongoCollection<FilterIndexDocument>;
  let builder: PongoCollectionSQLBuilder;
  let originalIndexes: { indexname: string; oid: number; indexdef: string }[];
  let originalMigrations: { name: string; sql_hash: string }[];
  let legacyMembershipPlan: string;
  let legacyMembershipIds: string[];
  let correctedMembershipPlanBeforeUpgrade: string;
  const nestedMembership = {
    'nested.a': { $in: [4999, 5000] },
  } as PongoFilter<FilterIndexDocument>;

  const indexes = async () =>
    (
      await pool.execute.query<{
        indexname: string;
        oid: number;
        indexdef: string;
      }>(SQL`
    SELECT i.indexname, c.oid, i.indexdef
    FROM pg_indexes i JOIN pg_class c ON c.relname = i.indexname
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = i.schemaname
    WHERE i.tablename = ${tableName} AND i.schemaname = 'public'
    ORDER BY i.indexname
  `)
    ).rows;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    pool = pgPool({ connectionString: database.connectionString });
    const oldSchema = pongoSchema.db({ collections: { records: definition } });
    await runSQLMigrations(pool, [...oldSchema.migrations()]);
    originalIndexes = await indexes();
    originalMigrations = (
      await pool.execute.query<{ name: string; sql_hash: string }>(
        SQL`SELECT name, sql_hash FROM dmb_migrations ORDER BY name`,
      )
    ).rows;
    const legacy = pongoClient({
      driver: pgDriver,
      connectionString: database.connectionString,
      schema: { autoMigration: 'None' },
    });
    try {
      const records = legacy
        .db()
        .collection<FilterIndexDocument>(tableName, { definition });
      await seedFilterIndexingCollection(records);
      await pool.execute.command(
        SQL`VACUUM (ANALYZE) ${records.schema.component.fullName}`,
      );
      const legacyQuery = SQL`SELECT _id FROM ${records.schema.component.fullName} WHERE data #>> '{nested,a}' = ANY (${['4999', '5000']})`;
      legacyMembershipPlan = (await pool.execute.explain(legacyQuery)).join(
        '\n',
      );
      legacyMembershipIds = (
        await pool.execute.query<{ _id: string }>(legacyQuery)
      ).rows.map(({ _id }) => _id);
      correctedMembershipPlanBeforeUpgrade = (
        await records.sql.explain(
          postgresSQLBuilder(records.schema.component, JSONSerializer).find(
            nestedMembership,
          ),
        )
      ).join('\n');
    } finally {
      await legacy.close();
    }
    client = pongoClient({
      driver: pgDriver,
      connectionString: database.connectionString,
    });
    collection = client
      .db()
      .collection<FilterIndexDocument>(tableName, { definition });
    builder = postgresSQLBuilder(collection.schema.component, JSONSerializer);
    await collection.sql.command(
      SQL`VACUUM (ANALYZE) ${collection.schema.component.fullName}`,
    );
  });

  afterAll(async () => {
    await client?.close();
    await pool?.close();
    await database?.close();
  });

  it('restores indexed nested membership while including matching arrays', async () => {
    expect(legacyMembershipPlan).toContain('existing_nested_idx');
    expect(legacyMembershipIds).toEqual(['4999']);
    expect(correctedMembershipPlanBeforeUpgrade).toContain(
      `Seq Scan on ${tableName}`,
    );
    const upgradedPlan = (
      await collection.sql.explain(builder.find(nestedMembership))
    ).join('\n');
    expect(upgradedPlan).toMatch(/Index Scan/);
    expect(upgradedPlan).not.toContain(`Seq Scan on ${tableName}`);
    expect(
      (await collection.find(nestedMembership)).map(({ _id }) => _id).sort(),
    ).toEqual(['4999', 'array']);
  });

  describe.each(filteredOperations)('%s', (operation) => {
    it.each([
      {
        name: 'membership of a scalar or an array',
        filter: { a: { $in: [4999, 5000] } },
      },
      {
        name: 'nested membership',
        filter: {
          'nested.a': { $in: [4999, 5000] },
        } as PongoFilter<FilterIndexDocument>,
      },
      { name: 'numeric range', filter: { a: { $gt: 4998 } } },
    ])(
      'uses indexes declared before the upgrade for $name',
      async ({ filter }) => {
        const plan = (
          await collection.sql.explain(
            filterIndexingQuery(builder, operation, filter),
          )
        ).join('\n');
        expect(plan).toMatch(/Index Scan/);
        expect(plan).not.toContain(`Seq Scan on ${tableName}`);
        if (operation === 'find')
          expect(
            (await collection.find(filter)).map(({ _id }) => _id).sort(),
          ).toEqual(['4999', 'array']);
      },
    );
  });

  it('keeps existing indexes and their uniqueness constraints in place', async () => {
    const upgraded = await indexes();
    for (const index of originalIndexes) expect(upgraded).toContainEqual(index);
    await expect(
      collection.insertOne({ _id: 'duplicate', k: 4999 }),
    ).rejects.toThrow();
  });

  it('keeps the recorded hashes of existing migrations', async () => {
    const upgraded = (
      await pool.execute.query<{ name: string; sql_hash: string }>(
        SQL`SELECT name, sql_hash FROM dmb_migrations ORDER BY name`,
      )
    ).rows;
    for (const migration of originalMigrations)
      expect(upgraded).toContainEqual(migration);
    expect(upgraded.length).toBeGreaterThan(originalMigrations.length);
  });

  it('shares one document search index between declared paths', async () => {
    expect(
      (await indexes()).filter(({ indexdef }) =>
        indexdef.includes('USING gin'),
      ),
    ).toHaveLength(1);
  });

  it('uses the existing text index for string ranges after the upgrade', async () => {
    const plan = (
      await collection.sql.explain(
        builder.find({
          'label.text': { $gt: 'value-4998' },
        } as PongoFilter<FilterIndexDocument>),
      )
    ).join('\n');
    expect(plan).toContain('existing_label_idx');
    expect(plan).not.toContain(`Seq Scan on ${tableName}`);
  });

  it('uses the added value index for numeric sorting and pagination', async () => {
    const options = { sort: { a: 1 as const }, skip: 2, limit: 2 };
    const plan = (await collection.sql.explain(builder.find({}, options))).join(
      '\n',
    );
    expect(plan).toContain('pongo_value_');
    expect(plan).not.toContain('Sort');
    expect((await collection.find({}, options)).map(({ _id }) => _id)).toEqual([
      '0',
      '1',
    ]);
  });

  it('reports the added indexes as pending until migration when automatic migration only checks the schema', async () => {
    const name = 'checked_index_upgrade';
    const declared = pongoSchema.collection<{ a: number }>(name, {
      indexes: { a: pongoSchema.index('checked_a_idx', 'a') },
    });
    await runSQLMigrations(pool, [
      ...pongoSchema.db({ collections: { records: declared } }).migrations(),
    ]);
    const checked = pongoClient({
      driver: pgDriver,
      connectionString: database.connectionString,
      schema: { autoMigration: 'EnsureMigrated' },
    });
    try {
      const db = checked.db();
      const records = db.collection(name, { definition: declared });
      await expect(records.find({ a: 5 })).rejects.toBeInstanceOf(
        PendingMigrationsError,
      );
      const migrated = await db.schema.migrate();
      expect(migrated.applied).toHaveLength(2);
      await expect(records.find({ a: 5 })).resolves.toEqual([]);
    } finally {
      await checked.close();
    }
  });

  it('does not rebuild support indexes when a client reopens the database', async () => {
    const before = await indexes();
    const reopened = pongoClient({
      driver: pgDriver,
      connectionString: database.connectionString,
    });
    try {
      const db = reopened.db();
      db.collection(tableName, { definition });
      expect((await db.schema.migrate()).applied).toEqual([]);
      expect(await indexes()).toEqual(before);
    } finally {
      await reopened.close();
    }
  });

  it('keeps support indexes when a collection is renamed', async () => {
    const records = client
      .db()
      .collection<{ a: number }>('before_index_rename', {
        definition: pongoSchema.collection('before_index_rename', {
          indexes: { a: pongoSchema.index('renamed_a_idx', 'a') },
        }),
      });
    await records.insertOne({ a: 5 });
    const before = await client
      .db()
      .sql.query<{ indexname: string }>(
        SQL`SELECT indexname FROM pg_indexes WHERE tablename = 'before_index_rename' ORDER BY indexname`,
      );
    await records.rename('after_index_rename');
    const after = await client
      .db()
      .sql.query<{ indexname: string }>(
        SQL`SELECT indexname FROM pg_indexes WHERE tablename = 'after_index_rename' ORDER BY indexname`,
      );
    expect(after).toEqual(before);
  });

  it('shares a value index between ordinary and unique declarations of the same path', async () => {
    const name = 'shared_value_index';
    const records = client.db().collection<{ a: number }>(name, {
      definition: pongoSchema.collection(name, {
        indexes: {
          a: pongoSchema.index('shared_a_idx', 'a'),
          uniqueA: pongoSchema.index.unique('shared_a_uq', 'a'),
        },
      }),
    });
    await records.insertOne({ a: 5 });
    const rows = await client
      .db()
      .sql.query<{ indexdef: string }>(
        SQL`SELECT indexdef FROM pg_indexes WHERE tablename = ${name}`,
      );
    expect(
      rows.filter(({ indexdef }) => indexdef.includes("data -> 'a'")),
    ).toHaveLength(1);
  });

  it('reuses the value index when another declaration for its path is added later', async () => {
    const name = 'evolving_value_index';
    const original = pongoSchema.index('z_evolving_a_idx', 'a');
    const records = client.db().collection<{ a: number }>(name, {
      definition: pongoSchema.collection(name, { indexes: { a: original } }),
    });
    await records.insertOne({ a: 5 });
    const reopened = pongoClient({
      driver: pgDriver,
      connectionString: database.connectionString,
    });
    try {
      reopened.db().collection(name, {
        definition: pongoSchema.collection(name, {
          indexes: {
            a: original,
            uniqueA: pongoSchema.index.unique('a_evolving_a_uq', 'a'),
          },
        }),
      });
      await reopened.db().schema.migrate();
      const rows = await pool.execute.query<{ indexdef: string }>(
        SQL`SELECT indexdef FROM pg_indexes WHERE tablename = ${name}`,
      );
      expect(
        rows.rows.filter(({ indexdef }) => indexdef.includes("data -> 'a'")),
      ).toHaveLength(1);
    } finally {
      await reopened.close();
    }
  });

  it('migrates path indexes of collections registered after earlier queries', async () => {
    const lateName = 'late_path_indexes';
    const late = client.db().collection<{ a: number }>(lateName, {
      definition: pongoSchema.collection(lateName, {
        indexes: { a: pongoSchema.index('late_a_idx', 'a') },
      }),
    });
    await late.insertOne({ a: 5 });
    const rows = await client
      .db()
      .sql.query<{ indexdef: string }>(
        SQL`SELECT indexdef FROM pg_indexes WHERE tablename = ${lateName}`,
      );
    expect(
      rows.filter(({ indexdef }) => indexdef.includes('USING gin')),
    ).toHaveLength(1);
    expect(rows.some(({ indexdef }) => indexdef.includes("data -> 'a'"))).toBe(
      true,
    );
  });

  it.each(['jsonb_ops', 'jsonb_path_ops'])(
    'reuses an existing whole-document %s index',
    async (operatorClass) => {
      const name = `reused_gin_${operatorClass}`;
      const existingIndexName = `${name}_data_idx`;
      const documents = client.db().collection<{ a: number }>(name, {
        definition: pongoSchema.collection(name, {
          indexes: {
            a: pongoSchema.index(`${name}_a_idx`, 'a'),
            document: pongoSchema.index.custom(
              existingIndexName,
              ({ tableReference, indexReference }) =>
                SQL`CREATE INDEX ${indexReference} ON ${tableReference} USING GIN (data ${SQL.plain(operatorClass)})`,
            ),
          },
        }),
      });
      await documents.insertOne({ a: 5 });
      const rows = await client
        .db()
        .sql.query<{ indexname: string }>(
          SQL`SELECT indexname FROM pg_indexes WHERE tablename = ${name} AND indexdef LIKE '%USING gin%'`,
        );
      expect(rows).toEqual([{ indexname: existingIndexName }]);
    },
  );

  it('adds a full-document index when an existing GIN index covers only some documents', async () => {
    const name = 'partial_gin';
    const documents = client.db().collection<{ a: number }>(name, {
      definition: pongoSchema.collection(name, {
        indexes: {
          a: pongoSchema.index(`${name}_a_idx`, 'a'),
          partial: pongoSchema.index.custom(
            `${name}_data_idx`,
            ({ tableReference, indexReference }) =>
              SQL`CREATE INDEX ${indexReference} ON ${tableReference} USING GIN (data) WHERE data ? 'present'`,
          ),
        },
      }),
    });
    await documents.insertOne({ a: 5 });
    const rows = await client
      .db()
      .sql.query<{ indexdef: string }>(
        SQL`SELECT indexdef FROM pg_indexes WHERE tablename = ${name} AND indexdef LIKE '%USING gin%'`,
      );
    expect(rows).toHaveLength(2);
    expect(
      rows.filter(({ indexdef }) => !indexdef.includes('WHERE')),
    ).toHaveLength(1);
  });

  it('creates support indexes in named schemas with quoted identifiers', async () => {
    const name = "records'_$pongo$";
    const schemaName = "audit'_$pongo$";
    const documents = client.db().collection<{ a: number }>(name, {
      databaseSchemaName: schemaName,
      definition: pongoSchema.collection(name, {
        indexes: { a: pongoSchema.index('quoted_a_idx', 'a') },
      }),
    });
    await documents.insertOne({ a: 5 });
    const rows = await client
      .db()
      .sql.query<{ indexdef: string }>(
        SQL`SELECT indexdef FROM pg_indexes WHERE schemaname = ${schemaName} AND tablename = ${name}`,
      );
    expect(
      rows.filter(({ indexdef }) => indexdef.includes('USING gin')),
    ).toHaveLength(1);
    expect(await documents.countDocuments({ a: { $in: [5] } })).toBe(1n);
  });
});
