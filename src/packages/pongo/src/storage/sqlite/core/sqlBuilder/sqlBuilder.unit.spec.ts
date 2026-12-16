import {
  DefaultDatabaseSchemaName,
  DumboError,
  JSONSerializer,
  SQL,
} from '@event-driven-io/dumbo';
import { sqliteFormatter } from '@event-driven-io/dumbo/sqlite';
import { randomUUID } from 'crypto';
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  pongoSchema,
  type ExpectedDocumentVersion,
  type PongoCollectionComponent,
  type PongoCollectionIndexes,
  type PongoCollectionSQLBuilder,
} from '../../../../core';
import { sqliteSQLBuilder } from './index';

const assertNotImplementedError = (call: () => unknown) => {
  try {
    call();
  } catch (error) {
    if (!DumboError.isInstanceOf(error)) {
      assert.fail(`Expected a DumboError, got: ${String(error)}`);
    }

    assert.equal(error.errorType, 'NotImplementedError');
    assert.equal(error.errorCode, 501);
    return;
  }

  assert.fail('Expected the call to throw');
};

const formatSQL = (sql: SQL, formatter = sqliteFormatter) =>
  formatter.format(sql, { serializer: JSONSerializer });

const defaultSchema = DefaultDatabaseSchemaName;

const collectionInSchema = (schemaName: string, collectionName: string) =>
  collectionInSchemaWithIndexes(schemaName, collectionName, { indexes: {} });

const collectionInSchemaWithIndexes = <
  const Indexes extends PongoCollectionIndexes,
>(
  schemaName: string,
  collectionName: string,
  options: { indexes: Indexes },
) => ({
  collection: databaseInSchemaWithIndexes(schemaName, collectionName, options)
    .collection,
});

const databaseInSchemaWithIndexes = <
  const Indexes extends PongoCollectionIndexes,
>(
  schemaName: string,
  collectionName: string,
  options: { indexes: Indexes },
) => {
  const collection = pongoSchema.collection(collectionName, { ...options });
  const placedCollection =
    schemaName === DefaultDatabaseSchemaName
      ? collection
      : collection.withDatabaseSchemaName(schemaName);

  return {
    collection: placedCollection,
    database:
      schemaName === DefaultDatabaseSchemaName
        ? pongoSchema.db({ collections: { collection } })
        : pongoSchema.db({
            schemas: {
              [schemaName]: pongoSchema.schema(schemaName, { collection }),
            },
          }),
  };
};

const builderFor = (
  fixture: Readonly<{
    collection: PongoCollectionComponent;
  }>,
): PongoCollectionSQLBuilder =>
  sqliteSQLBuilder(fixture.collection, JSONSerializer);

const rendersSQL = (migration: { sqls: SQL[] }): boolean =>
  migration.sqls.some(
    (sql) => formatSQL(sql, sqliteFormatter).query.trim().length > 0,
  );

const migrationsFor = (
  database: ReturnType<typeof databaseInSchemaWithIndexes>['database'],
) => database.migrations().filter(rendersSQL);

describe('sqliteSQLBuilder', () => {
  const collectionName = 'testCollection';
  const builder = builderFor(collectionInSchema(defaultSchema, collectionName));
  const specialDocument = {
    _id: 'special-id',
    title: "director's cut",
    nested: {
      quote: "owner's copy",
      unicode: 'Zażółć gęślą jaźń',
      jsonLike: `{"title":"director's cut"}`,
      dateLike: '2024-07-15T16:30:00.000Z',
      bigintLike: '9007199254740993',
    },
    tags: ["can't", '東京', '$.path[0]'],
  };
  const specialDocumentJSON = JSONSerializer.serialize(specialDocument);

  describe('createCollection', () => {
    it('creates a collection from its Dumbo columns', () => {
      const [result] = builder.createCollection();
      const { query } = formatSQL(result!, sqliteFormatter);

      assert.strictEqual(
        query,
        `CREATE TABLE IF NOT EXISTS "${collectionName}" (_id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', _version INTEGER NOT NULL DEFAULT 1, _partition TEXT NOT NULL DEFAULT 'png_global', _archived INTEGER NOT NULL DEFAULT FALSE, _created DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, _updated DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      );
    });
  });

  describe('schema migrations', () => {
    const singleLine = (value: string) => value.replace(/\s+/g, ' ').trim();

    it('keeps default schema migrations unprefixed', () => {
      const migrations = migrationsFor(
        databaseInSchemaWithIndexes(defaultSchema, 'users', {
          indexes: {},
        }).database,
      );
      const { query } = formatSQL(migrations[0]!.sqls[0]!, sqliteFormatter);

      assert.equal(migrations[0]!.name, 'table:pongo_collection:users:create');
      assert.ok(query.includes('CREATE TABLE IF NOT EXISTS users'));
    });

    it('keeps concrete main schema migrations unprefixed', () => {
      const collection = collectionInSchema(defaultSchema, 'users');
      const migrations = migrationsFor(
        databaseInSchemaWithIndexes(defaultSchema, 'users', {
          indexes: {},
        }).database,
      );
      const { query } = formatSQL(migrations[0]!.sqls[0]!, sqliteFormatter);
      const builder = builderFor(collection);
      const insert = formatSQL(
        builder.insertOne({ _id: '1', name: 'Oskar' }),
        sqliteFormatter,
      );

      assert.equal(migrations[0]!.name, 'table:pongo_collection:users:create');
      assert.ok(query.includes('CREATE TABLE IF NOT EXISTS users'));
      assert.ok(insert.query.includes('INSERT OR IGNORE INTO users'));
      assert.ok(!query.includes('main_users'));
      assert.ok(!insert.query.includes('main_users'));
    });

    it('prefixes explicit schema migrations and runtime SQL', () => {
      const collection = collectionInSchema('crm', 'users');
      const migrations = migrationsFor(
        databaseInSchemaWithIndexes('crm', 'users', {
          indexes: {},
        }).database,
      );
      const { query } = formatSQL(migrations[0]!.sqls[0]!, sqliteFormatter);
      const builder = builderFor(collection);
      const insert = formatSQL(
        builder.insertOne({ _id: '1', name: 'Oskar' }),
        sqliteFormatter,
      );

      assert.equal(
        migrations[0]!.name,
        'table:pongo_collection:crm:users:create',
      );
      assert.ok(query.includes('CREATE TABLE IF NOT EXISTS "crm.users"'));
      assert.ok(insert.query.includes('INSERT OR IGNORE INTO "crm.users"'));
    });

    it('keeps ambiguous logical schema tuples on distinct physical tables', () => {
      const first = databaseInSchemaWithIndexes('a', 'b_c', {
        indexes: {},
      }).database;
      const second = databaseInSchemaWithIndexes('a_b', 'c', {
        indexes: {},
      }).database;
      const firstSQL = formatSQL(
        migrationsFor(first)[0]!.sqls[0]!,
        sqliteFormatter,
      ).query;
      const secondSQL = formatSQL(
        migrationsFor(second)[0]!.sqls[0]!,
        sqliteFormatter,
      ).query;

      assert.notEqual(firstSQL, secondSQL);
      assert.ok(firstSQL.includes('a.b_c'));
      assert.ok(secondSQL.includes('a_b.c'));
    });

    it('reserves dotted native table and index names', () => {
      assert.throws(
        () =>
          formatSQL(
            builderFor(collectionInSchema(defaultSchema, 'crm.users')).findOne(
              SQL``,
            ),
            sqliteFormatter,
          ),
        /SQLite table names containing \. are reserved/,
      );
      assert.throws(
        () =>
          migrationsFor(
            databaseInSchemaWithIndexes(defaultSchema, 'users', {
              indexes: {
                email: pongoSchema.index('users.email_idx', 'email'),
              },
            }).database,
          ).forEach((migration) =>
            migration.sqls.forEach((sql) => formatSQL(sql, sqliteFormatter)),
          ),
        /SQLite index names containing \. are reserved/,
      );
    });

    const runtimeSQLCases: {
      name: keyof PongoCollectionSQLBuilder;
      sql: (builder: PongoCollectionSQLBuilder) => SQL;
      defaultIncludes: string;
      schemaIncludes: string;
    }[] = [
      {
        name: 'createCollection',
        sql: (builder) => SQL.merge(builder.createCollection(), '; '),
        defaultIncludes: 'CREATE TABLE IF NOT EXISTS users',
        schemaIncludes: 'CREATE TABLE IF NOT EXISTS "crm.users"',
      },
      {
        name: 'insertOne',
        sql: (builder) => builder.insertOne({ _id: '1', email: 'a@test' }),
        defaultIncludes: 'INSERT OR IGNORE INTO users',
        schemaIncludes: 'INSERT OR IGNORE INTO "crm.users"',
      },
      {
        name: 'insertMany',
        sql: (builder) => builder.insertMany([{ _id: '1', email: 'a@test' }]),
        defaultIncludes: 'INSERT OR IGNORE INTO users',
        schemaIncludes: 'INSERT OR IGNORE INTO "crm.users"',
      },
      {
        name: 'insertOrReplace',
        sql: (builder) =>
          builder.insertOrReplace([{ _id: '1', email: 'a@test' }]),
        defaultIncludes: 'INSERT INTO users',
        schemaIncludes: 'INSERT INTO "crm.users"',
      },
      {
        name: 'replaceOrInsertOne',
        sql: (builder) =>
          builder.replaceOrInsertOne<{ email: string; name: string }>(
            { email: 'a@test' },
            { email: 'b@test', name: 'B' },
            'new-id',
          ),
        defaultIncludes: 'INSERT INTO users',
        schemaIncludes: 'INSERT INTO "crm.users"',
      },
      {
        name: 'updateOne',
        sql: (builder) =>
          builder.updateOne<{ email: string; name: string }>(
            { email: 'a@test' },
            { $set: { name: 'A' } },
          ),
        defaultIncludes: 'UPDATE users',
        schemaIncludes: 'UPDATE "crm.users"',
      },
      {
        name: 'replaceOne',
        sql: (builder) =>
          builder.replaceOne<{ email: string; name: string }>(
            { email: 'a@test' },
            { email: 'b@test', name: 'B' },
          ),
        defaultIncludes: 'UPDATE users',
        schemaIncludes: 'UPDATE "crm.users"',
      },
      {
        name: 'updateMany',
        sql: (builder) =>
          builder.updateMany<{ email: string; name: string }>(
            { email: 'a@test' },
            { $set: { name: 'A' } },
          ),
        defaultIncludes: 'UPDATE users',
        schemaIncludes: 'UPDATE "crm.users"',
      },
      {
        name: 'deleteOne',
        sql: (builder) => builder.deleteOne({ email: 'a@test' }),
        defaultIncludes: 'DELETE FROM users',
        schemaIncludes: 'DELETE FROM "crm.users"',
      },
      {
        name: 'deleteMany',
        sql: (builder) => builder.deleteMany({ email: 'a@test' }),
        defaultIncludes: 'DELETE FROM users',
        schemaIncludes: 'DELETE FROM "crm.users"',
      },
      {
        name: 'replaceMany',
        sql: (builder) => builder.replaceMany([{ _id: '1', email: 'a@test' }]),
        defaultIncludes: 'UPDATE users',
        schemaIncludes: 'UPDATE "crm.users"',
      },
      {
        name: 'deleteManyByIds',
        sql: (builder) => builder.deleteManyByIds([{ _id: '1' }]),
        defaultIncludes: 'DELETE FROM users',
        schemaIncludes: 'DELETE FROM "crm.users"',
      },
      {
        name: 'findOne',
        sql: (builder) => builder.findOne({ email: 'a@test' }),
        defaultIncludes: 'FROM users',
        schemaIncludes: 'FROM "crm.users"',
      },
      {
        name: 'find',
        sql: (builder) => builder.find({}),
        defaultIncludes: 'FROM users',
        schemaIncludes: 'FROM "crm.users"',
      },
      {
        name: 'countDocuments',
        sql: (builder) => builder.countDocuments({}),
        defaultIncludes: 'FROM users',
        schemaIncludes: 'FROM "crm.users"',
      },
      {
        name: 'drop',
        sql: (builder) => builder.drop(),
        defaultIncludes: 'DROP TABLE IF EXISTS users',
        schemaIncludes: 'DROP TABLE IF EXISTS "crm.users"',
      },
    ];

    for (const testCase of runtimeSQLCases) {
      it(`uses default and prefixed schema tables in ${testCase.name}`, () => {
        const defaultBuilder = builderFor(
          collectionInSchema(defaultSchema, 'users'),
        );
        const schemaBuilder = builderFor(collectionInSchema('crm', 'users'));
        const defaultSQL = singleLine(
          formatSQL(testCase.sql(defaultBuilder), sqliteFormatter).query,
        );
        const schemaSQL = singleLine(
          formatSQL(testCase.sql(schemaBuilder), sqliteFormatter).query,
        );

        assert.ok(
          defaultSQL.includes(testCase.defaultIncludes),
          `${testCase.name} default got: ${defaultSQL}`,
        );
        assert.ok(
          !defaultSQL.includes('"crm.users"'),
          `${testCase.name} default should not use the CRM table: ${defaultSQL}`,
        );
        assert.ok(
          schemaSQL.includes(testCase.schemaIncludes),
          `${testCase.name} schema got: ${schemaSQL}`,
        );
      });
    }

    it('keeps declared JSON path indexes on the collection table', () => {
      const indexes = {
        email: pongoSchema.index('users_email_idx', 'email'),
        externalId: pongoSchema.index.unique('users_external_id_uq', [
          'external',
          'id',
        ]),
      };
      const { database, collection } = databaseInSchemaWithIndexes(
        defaultSchema,
        'users',
        {
          indexes,
        },
      );
      const migrations = migrationsFor(database);
      const queries = migrations.map(
        (migration) => formatSQL(migration.sqls[0]!, sqliteFormatter).query,
      );

      assert.equal(migrations.length, 3);
      assert.ok(
        queries[1]?.includes(
          "CREATE INDEX IF NOT EXISTS users_email_idx ON users (json_extract(data, '$.email'))",
        ),
      );
      assert.ok(
        queries[2]?.includes(
          "CREATE UNIQUE INDEX IF NOT EXISTS users_external_id_uq ON users (json_extract(data, '$.external.id'))",
        ),
      );
      const email = collection.indexes.email;
      const externalId = collection.indexes.externalId;
      assert.ok(email);
      assert.ok(externalId);
      assert.strictEqual(email.indexName, 'users_email_idx');
      assert.strictEqual(externalId.isUnique, true);
    });

    it('creates a number index on the same field expression as a string index', () => {
      const { database } = databaseInSchemaWithIndexes(defaultSchema, 'users', {
        indexes: {
          age: pongoSchema.index('users_age_idx', 'age', { type: 'number' }),
        },
      });
      const queries = migrationsFor(database).map(
        (migration) => formatSQL(migration.sqls[0]!, sqliteFormatter).query,
      );

      assert.ok(
        queries[1]?.includes(
          "CREATE INDEX IF NOT EXISTS users_age_idx ON users (json_extract(data, '$.age'))",
        ),
      );
    });

    it('keeps declared indexes on prefixed schema tables', () => {
      const indexes = {
        email: pongoSchema.index('users_email_idx', 'email'),
      };
      const { database, collection } = databaseInSchemaWithIndexes(
        'crm',
        'users',
        {
          indexes,
        },
      );
      const migrations = migrationsFor(database);
      const indexSQL = formatSQL(
        migrations[1]!.sqls[0]!,
        sqliteFormatter,
      ).query;

      assert.equal(migrations.length, 2);
      const email = collection.indexes.email;
      assert.ok(email);
      assert.strictEqual(email.indexName, indexes.email.indexName);
      assert.ok(
        indexSQL.includes(
          'CREATE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users"',
        ),
        `got: ${indexSQL}`,
      );
    });

    it('keeps declared document JSON indexes on the collection table', () => {
      const indexes = {
        email: pongoSchema.index('users_email_idx', 'email'),
        document: pongoSchema.index.json('users_data_idx'),
      };
      const { database, collection } = databaseInSchemaWithIndexes(
        defaultSchema,
        'users',
        {
          indexes,
        },
      );
      const migrations = migrationsFor(database);

      assert.deepStrictEqual(
        migrations.map((migration) => migration.name),
        [
          'table:pongo_collection:users:create',
          'index:pongo_index:users:users_email_idx:create',
          'index:pongo_index:users:users_data_idx:create',
        ],
      );
      const document = collection.indexes.document;
      assert.ok(document);
      assert.strictEqual(document.indexName, 'users_data_idx');
    });

    it('keeps custom index SQL hooks on the collection table', () => {
      let resolvedReferences:
        { tableReference: string; indexReference: string } | undefined;
      const indexes = {
        custom: pongoSchema.index.custom(
          'users_custom_data_idx',
          ({ tableReference, indexReference }) => {
            resolvedReferences = {
              tableReference: formatSQL(tableReference, sqliteFormatter).query,
              indexReference: formatSQL(indexReference, sqliteFormatter).query,
            };
            return SQL`CREATE INDEX IF NOT EXISTS ${indexReference} ON ${tableReference} (data)`;
          },
        ),
      };
      const { database, collection } = databaseInSchemaWithIndexes(
        'crm',
        'users',
        {
          indexes,
        },
      );
      const migrations = migrationsFor(database);

      assert.equal(migrations.length, 2);
      assert.deepStrictEqual(resolvedReferences, {
        tableReference: '"crm.users"',
        indexReference: '"crm.users_custom_data_idx"',
      });
      const custom = collection.indexes.custom;
      assert.ok(custom);
      assert.equal(typeof custom.sql, 'function');
    });
  });

  describe('insertOne', () => {
    it('should generate correct INSERT statement', () => {
      const document = { _id: randomUUID(), name: 'Test', age: 30 };
      const result = builder.insertOne(document);
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('INSERT OR IGNORE INTO'));
      assert.ok(query.includes('(_id, data, _version)'));
    });

    it('binds serialized document JSON without SQL-escaping string content', () => {
      const result = builder.insertOne(specialDocument);
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        specialDocument._id,
        specialDocumentJSON,
        '1',
      ]);
    });
  });

  describe('bound JSON params', () => {
    it('insertMany binds serialized JSON without SQL escaping', () => {
      const result = builder.insertMany([specialDocument]);
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        specialDocument._id,
        specialDocumentJSON,
        '1',
      ]);
    });

    it('insertOrReplace binds serialized JSON without SQL escaping', () => {
      const result = builder.insertOrReplace([specialDocument]);
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        specialDocument._id,
        specialDocumentJSON,
        specialDocument._id,
      ]);
    });

    it('updateOne binds $set JSON without SQL escaping', () => {
      const patch = {
        title: specialDocument.title,
        nested: specialDocument.nested,
      };
      const result = builder.updateOne<typeof specialDocument>(
        { _id: specialDocument._id },
        { $set: patch },
      );
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        JSONSerializer.serialize(patch.title),
        JSONSerializer.serialize(patch.nested),
        specialDocument._id,
      ]);
    });

    it('updateMany binds $set JSON and filter params without SQL escaping', () => {
      const patch = {
        title: specialDocument.title,
        nested: specialDocument.nested,
      };
      const result = builder.updateMany<typeof specialDocument>(
        { title: specialDocument.title },
        { $set: patch },
      );
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        JSONSerializer.serialize(patch.title),
        JSONSerializer.serialize(patch.nested),
        specialDocument.title,
        specialDocument.title,
      ]);
    });

    it('replaceOne binds replacement JSON without SQL escaping', () => {
      const replacement = {
        title: specialDocument.title,
        nested: specialDocument.nested,
        tags: specialDocument.tags,
      };
      const result = builder.replaceOne(
        { _id: specialDocument._id },
        replacement,
      );
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        JSONSerializer.serialize(replacement),
        specialDocument._id,
      ]);
    });

    it('replaceMany binds every serialized replacement without SQL escaping', () => {
      const secondDocument = {
        ...specialDocument,
        _id: 'special-id-2',
        title: "producer's notes",
        _version: 7n,
      };
      const result = builder.replaceMany([specialDocument, secondDocument]);
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        specialDocument._id,
        specialDocumentJSON,
        secondDocument._id,
        JSONSerializer.serialize(secondDocument),
        '7',
      ]);
    });
  });

  describe('insertOrReplace', () => {
    it('inserts at version 1 and bumps on conflict in a single statement', () => {
      const result = builder.insertOrReplace([
        { _id: randomUUID(), name: 'Test', age: 30 },
      ]);
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('INSERT INTO'));
      assert.ok(query.includes('(_id, data, _version)'));
      assert.ok(query.includes('ON CONFLICT(_id) DO UPDATE SET'));
      assert.ok(query.includes('json_patch(excluded.data'));
      assert.ok(query.includes(`"${collectionName}"._version + 1`));
      assert.ok(query.includes(`_updated = datetime('now')`));
      assert.ok(
        query.includes(
          'RETURNING _id, cast(_version as TEXT) as version, (_version = 1) as inserted',
        ),
      );
      assert.ok(!query.includes('DO NOTHING'));
    });

    it('emits one VALUES row per document', () => {
      const result = builder.insertOrReplace([
        { _id: 'a', name: 'A' },
        { _id: 'b', name: 'B' },
      ]);
      const { params } = formatSQL(result, sqliteFormatter);
      assert.ok(params.includes('a'));
      assert.ok(params.includes('b'));
    });
  });

  describe('replaceOrInsertOne', () => {
    it('matches by filter and upserts in a single statement', () => {
      const result = builder.replaceOrInsertOne<{ name: string; age: number }>(
        { name: 'Alice' },
        { name: 'Alice', age: 31 },
        'generated-id',
      );
      const { query, params } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('WITH target AS MATERIALIZED'), `got: ${query}`);
      assert.ok(query.includes('LIMIT 1'), `got: ${query}`);
      assert.ok(query.includes('COALESCE('), `got: ${query}`);
      assert.ok(query.includes('WHERE 1 = 1'), `got: ${query}`);
      assert.ok(
        query.includes('ON CONFLICT(_id) DO UPDATE SET'),
        `got: ${query}`,
      );
      assert.ok(query.includes(`_updated = datetime('now')`), `got: ${query}`);
      assert.ok(
        query.includes(
          'RETURNING _id, cast(_version as TEXT) as version, (_version = 1) as inserted',
        ),
        `got: ${query}`,
      );
      assert.ok(params.includes('generated-id'));
    });
  });

  describe('find operations', () => {
    it('should handle empty filter', () => {
      const result = builder.find({});
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('SELECT data, _id, _version FROM'));
      assert.ok(!query.includes('WHERE'));
    });

    it('should handle simple equality filter', () => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any
      const result = builder.find({ name: 'John' } as any);
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('WHERE'));
      assert.ok(query.includes('json_extract'));
    });

    it('binds string filter values without SQL escaping', () => {
      const result = builder.find({
        title: specialDocument.title,
      });
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        specialDocument.title,
        specialDocument.title,
      ]);
    });

    it('binds nested object equality values without SQL escaping', () => {
      const result = builder.find({
        nested: { quote: specialDocument.nested.quote },
      });
      const { params } = formatSQL(result, sqliteFormatter);

      assert.deepStrictEqual(params, [
        specialDocument.nested.quote,
        specialDocument.nested.quote,
        specialDocument.nested.quote,
        specialDocument.nested.quote,
        specialDocument.nested.quote,
      ]);
    });

    it('should handle limit and skip options', () => {
      const result = builder.find({}, { limit: 10, skip: 5 });
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('LIMIT'));
      assert.ok(query.includes('OFFSET'));
    });

    it('empty sort object produces no ORDER BY clause', () => {
      const result = builder.find({}, { sort: {} });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(!query.includes('ORDER BY'), `got: ${query}`);
    });

    it('sorts ASC by a single field', () => {
      const result = builder.find({}, { sort: { name: 1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(
        query.includes(`ORDER BY json_extract(data, '$.name') ASC`),
        `got: ${query}`,
      );
    });

    it('sorts DESC by a single field', () => {
      const result = builder.find({}, { sort: { created_at: -1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(
        query.includes(`ORDER BY json_extract(data, '$.created_at') DESC`),
        `got: ${query}`,
      );
    });

    it('ORDER BY appears before LIMIT', () => {
      const result = builder.find({}, { sort: { name: 1 }, limit: 10 });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(
        query.indexOf('ORDER BY') < query.indexOf('LIMIT'),
        `got: ${query}`,
      );
    });

    it('sort + limit + skip produces correct clause order', () => {
      const result = builder.find(
        {},
        { sort: { name: 1 }, limit: 10, skip: 5 },
      );
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(/ORDER BY.*LIMIT.*OFFSET/s.test(query), `got: ${query}`);
    });

    it('sorts by multiple fields', () => {
      const result = builder.find({}, { sort: { age: -1, name: 1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(
        query.includes(
          `ORDER BY json_extract(data, '$.age') DESC,json_extract(data, '$.name') ASC`,
        ),
        `got: ${query}`,
      );
    });

    it('sorts by a nested field', () => {
      const result = builder.find({}, { sort: { 'address.city': 1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(
        query.includes(`ORDER BY json_extract(data, '$.address.city') ASC`),
        `got: ${query}`,
      );
    });

    it('sorts by a deeply nested field (3 levels)', () => {
      const result = builder.find({}, { sort: { 'a.b.c': -1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(
        query.includes(`ORDER BY json_extract(data, '$.a.b.c') DESC`),
        `got: ${query}`,
      );
    });

    it('sorts by _id using the native column, not the JSON field', () => {
      const result = builder.find({}, { sort: { _id: 1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(query.includes('ORDER BY _id ASC'), `got: ${query}`);
      assert.ok(!query.includes('json_extract'), `got: ${query}`);
    });

    it('sorts by _version using the native column, not the JSON field', () => {
      const result = builder.find({}, { sort: { _version: -1 } });
      const { query } = formatSQL(result, sqliteFormatter);
      assert.ok(query.includes('ORDER BY _version DESC'), `got: ${query}`);
      assert.ok(!query.includes('json_extract'), `got: ${query}`);
    });
  });

  describe('update operations', () => {
    it('should handle $set operator', () => {
      const result = builder.updateOne<{ name: string }>(
        { _id: 'test-id' },
        { $set: { name: 'Updated' } },
      );
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('UPDATE'));
      assert.ok(query.includes('json_patch') || query.includes('json_set'));
    });

    it('should handle $inc operator', () => {
      const result = builder.updateOne<{ count: number }>(
        { _id: 'test-id' },
        { $inc: { count: 1 } },
      );
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('json_set'));
      assert.ok(query.includes('json_extract'));
    });

    it('should handle $push operator', () => {
      const result = builder.updateOne<{ tags: string }>(
        { _id: 'test-id' },
        { $push: { tags: 'new-tag' } },
      );
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('json_set'));
      assert.ok(query.includes('json_type') || query.includes('json_array'));
    });
  });

  describe('delete operations', () => {
    it('should generate correct DELETE statement', () => {
      const result = builder.deleteOne({ _id: 'test-id' });
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('DELETE FROM'));
      assert.ok(query.includes('WHERE'));
    });

    it('should handle expected version in deleteOne', () => {
      const result = builder.deleteOne(
        { _id: 'test-id' },
        { expectedVersion: 2n },
      );
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('_version'));
    });
  });

  describe('expected version markers', () => {
    const queryFor = (
      expectedVersion: Exclude<
        ExpectedDocumentVersion,
        'DOCUMENT_DOES_NOT_EXIST'
      >,
    ) =>
      formatSQL(
        builder.deleteOne({ _id: 'test-id' }, { expectedVersion }),
        sqliteFormatter,
      ).query;

    it('adds no version check for DOCUMENT_EXISTS (existence enforced by the row match)', () => {
      assert.equal(
        queryFor('DOCUMENT_EXISTS'),
        queryFor('NO_CONCURRENCY_CHECK'),
      );
    });

    it('adds no version check for NO_CONCURRENCY_CHECK', () => {
      assert.ok(!queryFor('NO_CONCURRENCY_CHECK').includes('AND _version'));
    });

    it('adds a _version check for a concrete expected version', () => {
      const pinned = queryFor(2n);
      assert.ok(pinned.includes('AND _version'), `got: ${pinned}`);
      assert.notEqual(pinned, queryFor('NO_CONCURRENCY_CHECK'));
    });
  });

  describe('countDocuments', () => {
    it('should generate correct COUNT statement', () => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any
      const result = builder.countDocuments({ status: 'active' } as any);
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes('SELECT COUNT(1) as count'));
      assert.ok(query.includes('WHERE'));
    });
  });

  describe('logical operators', () => {
    it('supports top-level $or', () => {
      const result = builder.find<{ flag: boolean }>({
        $or: [{ flag: true }, { flag: false }],
      });
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes(' OR '), `got: ${query}`);
      assert.ok(!query.includes('$.$or'), `got: ${query}`);
      assert.ok(!query.includes('1 = 0'), `got: ${query}`);
      assert.ok(!query.includes('1 = 1'), `got: ${query}`);
    });

    it('ANDs normal fields with $or blocks', () => {
      const result = builder.find<{ flag: boolean; status: string }>({
        status: 'active',
        $or: [{ flag: true }, { flag: false }],
      });
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes(' AND '), `got: ${query}`);
      assert.ok(query.includes(' OR '), `got: ${query}`);
    });

    it('supports nested logical operators', () => {
      const result = builder.find<{ flag: boolean; status: string }>({
        $and: [
          { status: 'active' },
          { $or: [{ flag: true }, { flag: false }] },
        ],
      });
      const { query } = formatSQL(result, sqliteFormatter);

      assert.ok(query.includes(' AND '), `got: ${query}`);
      assert.ok(query.includes(' OR '), `got: ${query}`);
      assert.ok(!query.includes('1 = 0'), `got: ${query}`);
      assert.ok(!query.includes('1 = 1'), `got: ${query}`);
    });

    it('throws for unsupported root operators instead of treating them as fields', () => {
      const unsupportedFilter = {
        $text: { $search: 'active' },
      } as unknown as Parameters<typeof builder.find>[0];

      assert.throws(
        () => builder.find(unsupportedFilter),
        /Unsupported root operator: \$text/,
      );
      assertNotImplementedError(() => builder.find(unsupportedFilter));
    });

    it('throws for unsupported field operators', () => {
      const unsupportedFilter = {
        status: { $unsupported: 'active' },
      } as unknown as Parameters<typeof builder.find>[0];

      assert.throws(
        () => builder.find(unsupportedFilter),
        /Unsupported operator: \$unsupported/,
      );
      assertNotImplementedError(() => builder.find(unsupportedFilter));
    });

    it('throws for unsupported metadata operators', () => {
      const unsupportedFilter = {
        _id: { $unsupported: 'active' },
      } as unknown as Parameters<typeof builder.find>[0];

      assert.throws(
        () => builder.find(unsupportedFilter),
        /Unsupported operator: \$unsupported/,
      );
      assertNotImplementedError(() => builder.find(unsupportedFilter));
    });
  });

  describe('rendering builder SQL with SQL.format and SQL.describe', () => {
    it('SQL.format renders a filtered find into a parametrized query', () => {
      const result = builder.find<{ name: string }>({ name: 'Oskar' });

      const { query, params } = SQL.format(result, sqliteFormatter);

      assert.ok(
        query.startsWith(
          'SELECT data, _id, _version FROM "testCollection" WHERE',
        ),
        `got: ${query}`,
      );
      assert.ok(
        query.includes(`json_extract(data, '$.name') = ?`),
        `got: ${query}`,
      );
      assert.deepStrictEqual(params, ['Oskar', 'Oskar']);
    });

    it('SQL.format renders a filtered find the same as the formatter format method', () => {
      const result = builder.find<{ name: string }>(
        { name: 'Oskar' },
        { limit: 10 },
      );

      assert.deepStrictEqual(
        SQL.format(result, sqliteFormatter),
        formatSQL(result, sqliteFormatter),
      );
    });

    it('SQL.describe renders a filtered find with the collection table name', () => {
      const result = builder.find<{ name: string }>({ name: 'Oskar' });

      const described = SQL.describe(result, sqliteFormatter);

      assert.ok(
        described.startsWith(
          'SELECT data, _id, _version FROM "testCollection" WHERE',
        ),
        `got: ${described}`,
      );
      assert.ok(
        described.includes(`json_extract(data, '$.name') = "Oskar"`),
        `got: ${described}`,
      );
    });

    it('SQL.describe renders a filtered find the same as the formatter describe method', () => {
      const result = builder.find<{ name: string }>(
        { name: 'Oskar' },
        { limit: 10 },
      );

      assert.strictEqual(
        SQL.describe(result, sqliteFormatter),
        sqliteFormatter.describe(result, { serializer: JSONSerializer }),
      );
    });

    it('SQL.format renders insertOne the same as the formatter format method', () => {
      const result = builder.insertOne({ _id: 'user-1', name: 'Oskar' });

      assert.deepStrictEqual(
        SQL.format(result, sqliteFormatter),
        formatSQL(result, sqliteFormatter),
      );
    });

    it('SQL.describe renders updateOne the same as the formatter describe method', () => {
      const result = builder.updateOne<{ name: string }>(
        { _id: 'user-1' },
        { $set: { name: 'Anita' } },
      );

      assert.strictEqual(
        SQL.describe(result, sqliteFormatter),
        sqliteFormatter.describe(result, { serializer: JSONSerializer }),
      );
    });
  });
});

describe('sqliteSQLBuilder field path limits', () => {
  const builder = builderFor(collectionInSchema(defaultSchema, 'limits'));
  const pathWith8NumericParts: string = '0.1.2.3.4.5.6.7';
  const lastPosition: string = 'items.1500000';

  it('builds a find for a field path with 8 numeric parts, the most the limit allows', () => {
    const { query } = formatSQL(builder.find({ [pathWith8NumericParts]: 1 }));

    assert.ok(query.startsWith('SELECT'), query);
  });

  it('builds an update that pads an array up to position 1,500,000, the most the limit allows', () => {
    const { query } = formatSQL(
      builder.updateOne({ _id: '1' }, { $set: { [lastPosition]: 1 } }),
    );

    assert.ok(query.includes('1500000'), query);
  });
});
