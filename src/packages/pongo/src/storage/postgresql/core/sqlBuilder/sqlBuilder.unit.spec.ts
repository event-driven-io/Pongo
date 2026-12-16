import {
  DefaultDatabaseSchemaName,
  DumboError,
  JSONSerializer,
  SQL,
} from '@event-driven-io/dumbo';
import { pgFormatter } from '@event-driven-io/dumbo/pg';
import assert from 'assert';
import { describe, it } from 'vitest';
import { postgresSQLBuilder } from '.';
import {
  pongoSchema,
  type ExpectedDocumentVersion,
  type PongoCollectionComponent,
  type PongoCollectionIndexes,
  type PongoCollectionSQLBuilder,
} from '../../../../core';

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

const formatSQL = (sql: SQL, formatter = pgFormatter) =>
  formatter.format(sql, { serializer: JSONSerializer });

const databaseWithCollection = <const Indexes extends PongoCollectionIndexes>(
  schemaName: string,
  collectionName: string,
  indexes: Indexes,
) => {
  const collection = pongoSchema.collection(collectionName, { indexes });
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

const collectionInSchemaWithIndexes = <
  const Indexes extends PongoCollectionIndexes,
>(
  schemaName: string,
  collectionName: string,
  options: { indexes: Indexes },
) => ({
  collection: databaseWithCollection(
    schemaName,
    collectionName,
    options.indexes,
  ).collection,
});

const collectionInSchema = (schemaName: string, collectionName: string) =>
  collectionInSchemaWithIndexes(schemaName, collectionName, { indexes: {} });

const builderFor = (
  fixture: Readonly<{
    collection: PongoCollectionComponent;
  }>,
): PongoCollectionSQLBuilder =>
  postgresSQLBuilder(fixture.collection, JSONSerializer);

const rendersSQL = (migration: { sqls: SQL[] }): boolean =>
  migration.sqls.some(
    (sql) => formatSQL(sql, pgFormatter).query.trim().length > 0,
  );

const migrationsFor = (
  database: ReturnType<typeof databaseWithCollection>['database'],
) => database.migrations().filter(rendersSQL);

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

describe('bound JSON params', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  it.each(['$in', '$nin', '$all'] as const)(
    'binds a large %s list without expanding the SQL statement',
    (operator) => {
      const { query, params } = formatSQL(
        builder.find({
          a: { [operator]: Array.from({ length: 10_000 }, (_, i) => i) },
        }),
      );
      assert.ok(query.length < 2_000);
      assert.ok(params.length <= 4);
    },
  );

  it('insertOne binds serialized document JSON without SQL escaping', () => {
    const result = builder.insertOne(specialDocument);
    const { params } = formatSQL(result, pgFormatter);

    assert.deepStrictEqual(params, [
      specialDocument._id,
      specialDocumentJSON,
      '1',
    ]);
  });

  it('insertMany binds serialized JSON without SQL escaping', () => {
    const result = builder.insertMany([specialDocument]);
    const { params } = formatSQL(result, pgFormatter);

    assert.deepStrictEqual(params, [
      specialDocument._id,
      specialDocumentJSON,
      '1',
    ]);
  });

  it('insertOrReplace binds serialized JSON without SQL escaping', () => {
    const result = builder.insertOrReplace([specialDocument]);
    const { params } = formatSQL(result, pgFormatter);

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
    const { params } = formatSQL(result, pgFormatter);

    assert.deepStrictEqual(params, [
      specialDocument._id,
      JSONSerializer.serialize(patch.title),
      JSONSerializer.serialize(patch.nested),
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
    const { params } = formatSQL(result, pgFormatter);

    assert.deepStrictEqual(params, [
      JSONSerializer.serialize(patch.title),
      JSONSerializer.serialize(patch.nested),
      JSONSerializer.serialize(specialDocument.title),
      specialDocument.title,
      `$."title" ? (@.type() == "string" && @ == ${JSONSerializer.serialize(specialDocument.title)})`,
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
    const { params } = formatSQL(result, pgFormatter);

    assert.deepStrictEqual(params, [
      specialDocument._id,
      JSONSerializer.serialize(replacement),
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
    const { params } = formatSQL(result, pgFormatter);

    assert.deepStrictEqual(params, [
      specialDocument._id,
      specialDocumentJSON,
      secondDocument._id,
      JSONSerializer.serialize(secondDocument),
      '7',
    ]);
  });

  it('find binds string filter values against the JSON field expression without SQL escaping', () => {
    const result = builder.find({
      title: specialDocument.title,
    });
    const { query, params } = formatSQL(result, pgFormatter);

    assert.ok(query.includes('data @? $3::jsonpath'), `got: ${query}`);
    assert.ok(!query.includes(specialDocument.title), `got: ${query}`);
    assert.deepStrictEqual(params, [
      JSONSerializer.serialize(specialDocument.title),
      specialDocument.title,
      `$."title" ? (@.type() == "string" && @ == ${JSONSerializer.serialize(specialDocument.title)})`,
    ]);
  });

  it('find binds nested object equality values against the nested JSON field expression', () => {
    const result = builder.find({
      nested: { quote: specialDocument.nested.quote },
    });
    const { query, params } = formatSQL(result, pgFormatter);

    assert.ok(query.includes('data @? $3::jsonpath'), `got: ${query}`);
    assert.deepStrictEqual(params, [
      JSONSerializer.serialize(specialDocument.nested.quote),
      specialDocument.nested.quote,
      `$."nested"."quote" ? (@.type() == "string" && @ == ${JSONSerializer.serialize(specialDocument.nested.quote)})`,
    ]);
  });

  it('find binds apostrophes in field names as part of the JSON path parameter', () => {
    const result = builder.find({
      "director's.title": specialDocument.title,
    });
    const { query, params } = formatSQL(result, pgFormatter);

    assert.ok(query.includes('data @? $3::jsonpath'), `got: ${query}`);
    assert.ok(!query.includes("director's"), `got: ${query}`);
    assert.deepStrictEqual(params, [
      JSONSerializer.serialize(specialDocument.title),
      specialDocument.title,
      `$."director's"."title" ? (@.type() == "string" && @ == ${JSONSerializer.serialize(specialDocument.title)})`,
    ]);
  });
});

describe('postgres collection schema migrations', () => {
  const singleLine = (value: string) => value.replace(/\s+/g, ' ').trim();

  it('keeps default schema migrations unqualified for compatibility', () => {
    const migrations = migrationsFor(
      databaseWithCollection(DefaultDatabaseSchemaName, 'users', {}).database,
    );
    const { query } = formatSQL(migrations[0]!.sqls[0]!, pgFormatter);

    assert.strictEqual(
      migrations[0]!.name,
      'table:pongo_collection:users:create',
    );
    assert.ok(query.includes('CREATE TABLE IF NOT EXISTS users'));
  });

  it('creates an explicit PostgreSQL schema before its collection table', () => {
    const { database, collection } = databaseWithCollection('crm', 'users', {});
    const [schemaMigration, tableMigration] = migrationsFor(database);
    assert.ok(schemaMigration);
    assert.ok(tableMigration);
    const createSchema = formatSQL(schemaMigration.sqls[0]!, pgFormatter);
    const createTable = formatSQL(tableMigration.sqls[0]!, pgFormatter);
    const builder = builderFor({ collection });
    const insert = formatSQL(
      builder.insertOne({ _id: '1', name: 'Oskar' }),
      pgFormatter,
    );

    assert.strictEqual(
      tableMigration.name,
      'table:pongo_collection:crm:users:create',
    );
    assert.strictEqual(schemaMigration.name, 'schema:crm:create');
    assert.ok(createSchema.query.includes('CREATE SCHEMA IF NOT EXISTS crm'));
    assert.ok(
      createTable.query.includes('CREATE TABLE IF NOT EXISTS crm.users'),
    );
    assert.ok(insert.query.includes('INSERT INTO crm.users'));
  });

  it('creates declared JSON indexes after the collection table', () => {
    const indexes = {
      email: pongoSchema.index('users_email_idx', 'email'),
      externalId: pongoSchema.index.unique('users_external_id_uq', [
        'external',
        'id',
      ]),
      document: pongoSchema.index.json('users_document_idx'),
    };
    const migrations = migrationsFor(
      databaseWithCollection(DefaultDatabaseSchemaName, 'users', indexes)
        .database,
    );
    const queries = migrations.flatMap((migration) =>
      migration.sqls.map((sql) => formatSQL(sql, pgFormatter).query),
    );

    assert.strictEqual(migrations.length, 4);
    assert.ok(
      queries[1]?.includes('CREATE INDEX IF NOT EXISTS users_email_idx'),
    );
    assert.ok(queries[1]?.includes(`data #>> '{email}' COLLATE "C"`));
    assert.ok(
      queries[2]?.includes(
        'CREATE UNIQUE INDEX IF NOT EXISTS users_external_id_uq',
      ),
    );
    assert.ok(queries[2]?.includes(`data #>> '{external,id}' COLLATE "C"`));
    assert.ok(
      queries[3]?.includes('CREATE INDEX IF NOT EXISTS users_document_idx'),
    );
    assert.ok(queries[3]?.includes('USING GIN (data)'));
  });

  it('creates a JSON index with the collation of the given locale', () => {
    const indexes = {
      name: pongoSchema.index('users_name_idx', 'name', {
        collation: { locale: 'de' },
      }),
      email: pongoSchema.index('users_email_idx', 'email', {
        collation: { locale: 'simple' },
      }),
    };
    const migrations = migrationsFor(
      databaseWithCollection(DefaultDatabaseSchemaName, 'users', indexes)
        .database,
    );
    const queries = migrations.flatMap((migration) =>
      migration.sqls.map((sql) => formatSQL(sql, pgFormatter).query),
    );

    assert.ok(queries[1]?.includes(`data #>> '{name}' COLLATE "de-x-icu"`));
    assert.ok(queries[2]?.includes(`data #>> '{email}' COLLATE "C"`));
  });

  it('creates a number index on the same field expression that filters compare', () => {
    const indexes = {
      age: pongoSchema.index('users_age_idx', 'age', { type: 'number' }),
      score: pongoSchema.index.unique('users_score_uq', 'profile.score', {
        type: 'number',
      }),
    };
    const migrations = migrationsFor(
      databaseWithCollection(DefaultDatabaseSchemaName, 'users', indexes)
        .database,
    );
    const queries = migrations.flatMap((migration) =>
      migration.sqls.map((sql) => formatSQL(sql, pgFormatter).query),
    );

    assert.ok(queries[1]?.endsWith(`ON users ((data -> 'age'))`));
    assert.ok(queries[2]?.endsWith(`ON users ((data #> '{profile,score}'))`));
  });

  it('accepts a collation only on string indexes', () => {
    pongoSchema.index('users_age_idx', 'age', {
      type: 'number',
      // @ts-expect-error a number index has no collation
      collation: { locale: 'de' },
    });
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
      schemaIncludes: 'CREATE TABLE IF NOT EXISTS crm.users',
    },
    {
      name: 'insertOne',
      sql: (builder) => builder.insertOne({ _id: '1', email: 'a@test' }),
      defaultIncludes: 'INSERT INTO users',
      schemaIncludes: 'INSERT INTO crm.users',
    },
    {
      name: 'insertMany',
      sql: (builder) => builder.insertMany([{ _id: '1', email: 'a@test' }]),
      defaultIncludes: 'INSERT INTO users',
      schemaIncludes: 'INSERT INTO crm.users',
    },
    {
      name: 'insertOrReplace',
      sql: (builder) =>
        builder.insertOrReplace([{ _id: '1', email: 'a@test' }]),
      defaultIncludes: 'INSERT INTO users',
      schemaIncludes: 'INSERT INTO crm.users',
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
      schemaIncludes: 'INSERT INTO crm.users',
    },
    {
      name: 'updateOne',
      sql: (builder) =>
        builder.updateOne<{ email: string; name: string }>(
          { email: 'a@test' },
          { $set: { name: 'A' } },
        ),
      defaultIncludes: 'UPDATE users',
      schemaIncludes: 'UPDATE crm.users',
    },
    {
      name: 'replaceOne',
      sql: (builder) =>
        builder.replaceOne<{ email: string; name: string }>(
          { email: 'a@test' },
          { email: 'b@test', name: 'B' },
        ),
      defaultIncludes: 'UPDATE users',
      schemaIncludes: 'UPDATE crm.users',
    },
    {
      name: 'updateMany',
      sql: (builder) =>
        builder.updateMany<{ email: string; name: string }>(
          { email: 'a@test' },
          { $set: { name: 'A' } },
        ),
      defaultIncludes: 'UPDATE users',
      schemaIncludes: 'UPDATE crm.users',
    },
    {
      name: 'deleteOne',
      sql: (builder) => builder.deleteOne({ email: 'a@test' }),
      defaultIncludes: 'DELETE FROM users',
      schemaIncludes: 'DELETE FROM crm.users',
    },
    {
      name: 'deleteMany',
      sql: (builder) => builder.deleteMany({ email: 'a@test' }),
      defaultIncludes: 'DELETE FROM users',
      schemaIncludes: 'DELETE FROM crm.users',
    },
    {
      name: 'replaceMany',
      sql: (builder) => builder.replaceMany([{ _id: '1', email: 'a@test' }]),
      defaultIncludes: 'UPDATE users',
      schemaIncludes: 'UPDATE crm.users',
    },
    {
      name: 'deleteManyByIds',
      sql: (builder) => builder.deleteManyByIds([{ _id: '1' }]),
      defaultIncludes: 'DELETE FROM users',
      schemaIncludes: 'DELETE FROM crm.users',
    },
    {
      name: 'findOne',
      sql: (builder) => builder.findOne({ email: 'a@test' }),
      defaultIncludes: 'FROM users',
      schemaIncludes: 'FROM crm.users',
    },
    {
      name: 'find',
      sql: (builder) => builder.find({}),
      defaultIncludes: 'FROM users',
      schemaIncludes: 'FROM crm.users',
    },
    {
      name: 'countDocuments',
      sql: (builder) => builder.countDocuments({}),
      defaultIncludes: 'FROM users',
      schemaIncludes: 'FROM crm.users',
    },
    {
      name: 'drop',
      sql: (builder) => builder.drop(),
      defaultIncludes: 'DROP TABLE IF EXISTS users',
      schemaIncludes: 'DROP TABLE IF EXISTS crm.users',
    },
  ];

  for (const testCase of runtimeSQLCases) {
    it(`uses default and explicit PostgreSQL schemas in ${testCase.name}`, () => {
      const defaultBuilder = builderFor(
        collectionInSchema(DefaultDatabaseSchemaName, 'users'),
      );
      const schemaBuilder = builderFor(collectionInSchema('crm', 'users'));
      const defaultSQL = singleLine(
        formatSQL(testCase.sql(defaultBuilder), pgFormatter).query,
      );
      const schemaSQL = singleLine(
        formatSQL(testCase.sql(schemaBuilder), pgFormatter).query,
      );

      assert.ok(
        defaultSQL.includes(testCase.defaultIncludes),
        `${testCase.name} default got: ${defaultSQL}`,
      );
      assert.ok(
        !defaultSQL.includes('crm.users'),
        `${testCase.name} default should not use crm.users: ${defaultSQL}`,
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
    const { database, collection } = databaseWithCollection(
      DefaultDatabaseSchemaName,
      'users',
      indexes,
    );
    const migrations = migrationsFor(database);
    const emailIndex = collection.indexes.email;
    const externalIdIndex = collection.indexes.externalId;

    assert.deepStrictEqual(
      migrations.map(({ name }) => name),
      [
        'table:pongo_collection:users:create',
        'index:pongo_index:users:users_email_idx:create',
        'index:pongo_index:users:users_external_id_uq:create',
      ],
    );
    assert.ok(emailIndex);
    assert.ok(externalIdIndex);
    assert.strictEqual(emailIndex.indexName, 'users_email_idx');
    assert.strictEqual(externalIdIndex.isUnique, true);
  });

  it('keeps declared document JSON indexes on the collection table', () => {
    const indexes = {
      document: pongoSchema.index.json('users_data_idx'),
    };
    const { database, collection } = databaseWithCollection(
      DefaultDatabaseSchemaName,
      'users',
      indexes,
    );
    const migrations = migrationsFor(database);
    const documentIndex = collection.indexes.document;

    assert.strictEqual(migrations.length, 2);
    assert.ok(documentIndex);
    assert.strictEqual(documentIndex.indexName, 'users_data_idx');
  });

  it('keeps declared indexes on explicit PostgreSQL schema tables', () => {
    const indexes = {
      email: pongoSchema.index('users_email_idx', 'email'),
    };
    const { database, collection } = databaseWithCollection(
      'crm',
      'users',
      indexes,
    );
    const migrations = migrationsFor(database);
    const emailIndex = collection.indexes.email;

    assert.deepStrictEqual(
      migrations.map(({ name }) => name),
      [
        'schema:crm:create',
        'table:pongo_collection:crm:users:create',
        'index:pongo_index:crm:users:users_email_idx:create',
      ],
    );
    assert.ok(emailIndex);
    assert.strictEqual(emailIndex.indexName, indexes.email.indexName);
  });

  it('keeps custom index SQL hooks on the collection table', () => {
    let resolvedReferences:
      { tableReference: string; indexReference: string } | undefined;
    const indexes = {
      custom: pongoSchema.index.custom(
        'users_custom_data_idx',
        ({ tableReference, indexReference }) => {
          resolvedReferences = {
            tableReference: formatSQL(tableReference, pgFormatter).query,
            indexReference: formatSQL(indexReference, pgFormatter).query,
          };
          return SQL`CREATE INDEX IF NOT EXISTS ${indexReference} ON ${tableReference} USING GIN (data jsonb_path_ops)`;
        },
      ),
    };
    const { database, collection } = databaseWithCollection(
      'crm',
      'users',
      indexes,
    );
    const migrations = migrationsFor(database);
    const customIndex = collection.indexes.custom;

    assert.strictEqual(migrations.length, 3);
    assert.ok(customIndex);
    assert.deepStrictEqual(resolvedReferences, {
      tableReference: 'crm.users',
      indexReference: 'users_custom_data_idx',
    });
    assert.strictEqual(typeof customIndex.sql, 'function');
  });
});

describe('insertOrReplace()', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  it('inserts at version 1 and bumps on conflict in a single statement', () => {
    const query = builder.insertOrReplace([{ _id: 'u1', name: 'Alice' }]);
    const { query: sql } = formatSQL(query, pgFormatter);

    assert.ok(sql.includes('INSERT INTO'), `got: ${sql}`);
    assert.ok(sql.includes('(_id, data, _version)'), `got: ${sql}`);
    assert.ok(sql.includes('ON CONFLICT(_id) DO UPDATE SET'), `got: ${sql}`);
    assert.ok(sql.includes('EXCLUDED.data'), `got: ${sql}`);
    assert.ok(sql.includes('users._version + 1'), `got: ${sql}`);
    assert.ok(
      sql.includes(
        'RETURNING _id, _version AS version, (xmax = 0) AS inserted',
      ),
      `got: ${sql}`,
    );
    assert.ok(!sql.includes('DO NOTHING'), `got: ${sql}`);
  });

  it('emits one VALUES row per document', () => {
    const query = builder.insertOrReplace([
      { _id: 'a', name: 'A' },
      { _id: 'b', name: 'B' },
    ]);
    const { params } = formatSQL(query, pgFormatter);
    assert.ok(params.includes('a'));
    assert.ok(params.includes('b'));
  });
});

describe('replaceOrInsertOne()', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  it('matches by filter and upserts in a single statement with xmax inserted flag', () => {
    const query = builder.replaceOrInsertOne<{ name: string; age: number }>(
      { name: 'Alice' },
      { name: 'Alice', age: 31 },
      'generated-id',
    );
    const { query: sql, params } = formatSQL(query, pgFormatter);

    assert.ok(sql.includes('WITH target AS MATERIALIZED'), `got: ${sql}`);
    assert.ok(sql.includes('LIMIT 1'), `got: ${sql}`);
    assert.ok(sql.includes('COALESCE('), `got: ${sql}`);
    assert.ok(
      sql.includes('INSERT INTO users (_id, data, _version)'),
      `got: ${sql}`,
    );
    assert.ok(sql.includes('ON CONFLICT(_id) DO UPDATE SET'), `got: ${sql}`);
    assert.ok(
      sql.includes(
        'RETURNING _id, _version AS version, (xmax = 0) AS inserted',
      ),
      `got: ${sql}`,
    );
    assert.ok(params.includes('generated-id'));
  });
});

describe('find() query options', () => {
  it('should apply limit correctly', () => {
    const query = builderFor(
      collectionInSchema(DefaultDatabaseSchemaName, 'users'),
    ).find({}, { limit: 4 });
    assert.deepStrictEqual(formatSQL(query, pgFormatter), {
      query: 'SELECT data, _id, _version FROM users LIMIT $1 ;',
      params: [4],
    });
  });

  it('should apply offset correctly', () => {
    const query = builderFor(
      collectionInSchema(DefaultDatabaseSchemaName, 'users'),
    ).find({}, { skip: 123 });
    assert.deepStrictEqual(formatSQL(query, pgFormatter), {
      query: 'SELECT data, _id, _version FROM users OFFSET $1 ;',
      params: [123],
    });
  });

  it('should apply limit and offset in correct order', () => {
    const query = builderFor(
      collectionInSchema(DefaultDatabaseSchemaName, 'users'),
    ).find({}, { limit: 20, skip: 123 });
    assert.deepStrictEqual(formatSQL(query, pgFormatter), {
      query: 'SELECT data, _id, _version FROM users LIMIT $1 OFFSET $2 ;',
      params: [20, 123],
    });
  });
});

describe('find() sort option', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  it('sorts ASC by a single field', () => {
    const query = builder.find({}, { sort: { name: 1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.includes(`ORDER BY data -> 'name' ASC`), `got: ${sql}`);
  });

  it('sorts DESC by a single field', () => {
    const query = builder.find({}, { sort: { created_at: -1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(
      sql.includes(`ORDER BY data -> 'created_at' DESC`),
      `got: ${sql}`,
    );
  });

  it('ORDER BY appears before LIMIT', () => {
    const query = builder.find({}, { sort: { name: 1 }, limit: 10 });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.indexOf('ORDER BY') < sql.indexOf('LIMIT'), `got: ${sql}`);
  });

  it('sort + limit + skip produces correct clause order', () => {
    const query = builder.find({}, { sort: { name: 1 }, limit: 10, skip: 5 });
    const { query: sql, params } = formatSQL(query, pgFormatter);
    assert.ok(/ORDER BY.*LIMIT.*OFFSET/s.test(sql), `got: ${sql}`);
    assert.deepStrictEqual(params, [10, 5]);
  });

  it('empty sort object produces no ORDER BY clause', () => {
    const query = builder.find({}, { sort: {} });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(!sql.includes('ORDER BY'), `got: ${sql}`);
  });

  it('sorts by multiple fields', () => {
    const query = builder.find({}, { sort: { age: -1, name: 1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(
      sql.includes(
        `ORDER BY data -> 'age' DESC NULLS LAST,data -> 'name' ASC NULLS FIRST`,
      ),
      `got: ${sql}`,
    );
  });

  it('sorts by a nested field', () => {
    const query = builder.find({}, { sort: { 'address.city': 1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(
      sql.includes(`ORDER BY data #> '{address,city}' ASC`),
      `got: ${sql}`,
    );
  });

  it('sorts by a deeply nested field (3 levels)', () => {
    const query = builder.find({}, { sort: { 'a.b.c': -1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.includes(`ORDER BY data #> '{a,b,c}' DESC`), `got: ${sql}`);
  });

  it('places documents with missing field first on ASC sort (NULLS FIRST)', () => {
    const query = builder.find({}, { sort: { age: 1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.includes(`ASC NULLS FIRST`), `got: ${sql}`);
  });

  it('places documents with missing field last on DESC sort (NULLS LAST)', () => {
    const query = builder.find({}, { sort: { age: -1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.includes(`DESC NULLS LAST`), `got: ${sql}`);
  });

  it('sorts by _id using the native column, not the JSON field', () => {
    const query = builder.find({}, { sort: { _id: 1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.includes('ORDER BY _id ASC'), `got: ${sql}`);
    assert.ok(!sql.includes('data ->'), `got: ${sql}`);
  });

  it('sorts by _version using the native column, not the JSON field', () => {
    const query = builder.find({}, { sort: { _version: -1 } });
    const { query: sql } = formatSQL(query, pgFormatter);
    assert.ok(sql.includes('ORDER BY _version DESC'), `got: ${sql}`);
    assert.ok(!sql.includes('data ->'), `got: ${sql}`);
  });
});

describe('expected version markers', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  const queryFor = (
    expectedVersion: Exclude<
      ExpectedDocumentVersion,
      'DOCUMENT_DOES_NOT_EXIST'
    >,
  ) =>
    formatSQL(
      builder.deleteOne({ _id: 'test-id' }, { expectedVersion }),
      pgFormatter,
    ).query;

  it('adds no version check for DOCUMENT_EXISTS (existence enforced by the row match)', () => {
    assert.equal(queryFor('DOCUMENT_EXISTS'), queryFor('NO_CONCURRENCY_CHECK'));
  });

  it('adds no version check for NO_CONCURRENCY_CHECK', () => {
    assert.ok(!queryFor('NO_CONCURRENCY_CHECK').includes('_version'));
  });

  it('adds a _version check for a concrete expected version', () => {
    const pinned = queryFor(2n);
    assert.ok(pinned.includes('_version'), `got: ${pinned}`);
    assert.notEqual(pinned, queryFor('NO_CONCURRENCY_CHECK'));
  });
});

describe('find() logical operators', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  it('supports top-level $or', () => {
    const query = builder.find<{ flag: boolean }>({
      $or: [{ flag: true }, { flag: false }],
    });
    const { query: sql } = formatSQL(query, pgFormatter);

    assert.ok(sql.includes(' OR '), `got: ${sql}`);
    assert.ok(!sql.includes('$.$or'), `got: ${sql}`);
    assert.ok(!sql.includes('1 = 0'), `got: ${sql}`);
    assert.ok(!sql.includes('1 = 1'), `got: ${sql}`);
  });

  it('ANDs normal fields with $or blocks', () => {
    const query = builder.find<{ flag: boolean; status: string }>({
      status: 'active',
      $or: [{ flag: true }, { flag: false }],
    });
    const { query: sql } = formatSQL(query, pgFormatter);

    assert.ok(sql.includes(' AND '), `got: ${sql}`);
    assert.ok(sql.includes(' OR '), `got: ${sql}`);
  });

  it('supports nested logical operators', () => {
    const query = builder.find<{ flag: boolean; status: string }>({
      $and: [{ status: 'active' }, { $or: [{ flag: true }, { flag: false }] }],
    });
    const { query: sql } = formatSQL(query, pgFormatter);

    assert.ok(sql.includes(' AND '), `got: ${sql}`);
    assert.ok(sql.includes(' OR '), `got: ${sql}`);
    assert.ok(!sql.includes('1 = 0'), `got: ${sql}`);
    assert.ok(!sql.includes('1 = 1'), `got: ${sql}`);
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
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'users'),
  );

  it('SQL.format renders a filtered find into a parametrized query', () => {
    const query = builder.find({ name: 'Oskar' });

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query:
        "SELECT data, _id, _version FROM users WHERE  ((data -> 'name' = $1::jsonb OR data -> 'name' > 'true'::jsonb) AND (data #>> '{name}' COLLATE \"C\" = $2 OR data #>> '{name}' COLLATE \"C\" LIKE '[%') AND data @? $3::jsonpath) ;",
      params: [
        '"Oskar"',
        'Oskar',
        '$."name" ? (@.type() == "string" && @ == "Oskar")',
      ],
    });
  });

  it('SQL.format renders a filtered find the same as the formatter format method', () => {
    const query = builder.find({ name: 'Oskar' }, { limit: 10 });

    assert.deepStrictEqual(
      SQL.format(query, pgFormatter),
      formatSQL(query, pgFormatter),
    );
  });

  it('SQL.describe renders a filtered find with the collection table name', () => {
    const query = builder.find({ name: 'Oskar' });
    const described = SQL.describe(query, pgFormatter);

    assert.ok(
      described.startsWith(
        "SELECT data, _id, _version FROM users WHERE  ((data -> 'name' = ",
      ),
      `got: ${described}`,
    );
  });

  it('SQL.describe renders a filtered find the same as the formatter describe method', () => {
    const query = builder.find({ name: 'Oskar' }, { limit: 10 });

    assert.strictEqual(
      SQL.describe(query, pgFormatter),
      pgFormatter.describe(query, { serializer: JSONSerializer }),
    );
  });

  it('SQL.format renders insertOne the same as the formatter format method', () => {
    const query = builder.insertOne({ _id: 'user-1', name: 'Oskar' });

    assert.deepStrictEqual(
      SQL.format(query, pgFormatter),
      formatSQL(query, pgFormatter),
    );
  });

  it('SQL.describe renders updateOne the same as the formatter describe method', () => {
    const query = builder.updateOne<{ name: string }>(
      { _id: 'user-1' },
      { $set: { name: 'Anita' } },
    );

    assert.strictEqual(
      SQL.describe(query, pgFormatter),
      pgFormatter.describe(query, { serializer: JSONSerializer }),
    );
  });
});

describe('postgresSQLBuilder field path limits', () => {
  const builder = builderFor(
    collectionInSchema(DefaultDatabaseSchemaName, 'limits'),
  );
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
