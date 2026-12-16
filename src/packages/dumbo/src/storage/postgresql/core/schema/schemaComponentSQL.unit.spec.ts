import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  createIndexSQL,
  DataError,
  databaseComponent,
  databaseSchemaComponent,
  DefaultDatabaseSchemaName,
  dumboSchema,
  indexComponent,
  jsonDocumentIndexTarget,
  jsonPathIndexTarget,
  JSONSerializer,
  SQL,
  SQLIndexReference,
  SQLRenameIndex,
  SQLRenameTable,
  SQLTableReference,
} from '../../../../core';
import { pgFormatter } from '../sql';

const format = (sql: SQL): string =>
  pgFormatter.format(sql, { serializer: JSONSerializer }).query;

const identifier = {
  databaseSchemaName: 'audit',
  tableName: 'users',
  indexName: 'users_email_idx',
} satisfies Parameters<typeof createIndexSQL>[1];

describe('using Dumbo components in PostgreSQL schemas', () => {
  it('resolves table references from their full logical identifier', () => {
    assert.strictEqual(
      format(SQL`${SQLTableReference.from(identifier)}`),
      'audit.users',
    );
    assert.strictEqual(
      format(
        SQL`${SQLTableReference.from({
          ...identifier,
          databaseSchemaName: 'public',
        })}`,
      ),
      'public.users',
    );
    assert.strictEqual(
      format(
        SQL`${SQLTableReference.from({
          ...identifier,
          databaseSchemaName: DefaultDatabaseSchemaName,
        })}`,
      ),
      'users',
    );
  });

  it('creates a named schema and emits no migration for the default one', () => {
    const schemaSQLs = (schemaName: string): ReadonlyArray<string> =>
      databaseSchemaComponent({ schemaName })
        .migrations()
        .flatMap((migration) => migration.sqls)
        .map(format);

    assert.deepStrictEqual(schemaSQLs('audit'), [
      'CREATE SCHEMA IF NOT EXISTS audit',
    ]);
    assert.deepStrictEqual(schemaSQLs('public'), [
      'CREATE SCHEMA IF NOT EXISTS public',
    ]);
    assert.deepStrictEqual(schemaSQLs(DefaultDatabaseSchemaName), []);
  });

  it('renders the schema name of a schema declared under another record key', () => {
    const database = databaseComponent({
      schemas: {
        reporting: databaseSchemaComponent({
          schemaName: 'crm',
          tables: {
            customerDirectory: dumboSchema.table('users', {
              columns: {
                id: dumboSchema.column('id', SQL.column.type.Text),
              },
            }),
          },
        }),
      },
    });

    assert.deepStrictEqual(
      database
        .migrations()
        .flatMap((migration) => migration.sqls)
        .map(format),
      [
        'CREATE SCHEMA IF NOT EXISTS crm',
        'CREATE TABLE IF NOT EXISTS crm.users (id TEXT)',
      ],
    );
  });

  it('creates an index for ordinary columns', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: true,
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      'CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON audit.users (email)',
    );
  });

  it('creates an index over several columns', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email', 'tenant'],
      isUnique: false,
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      'CREATE INDEX IF NOT EXISTS users_email_idx ON audit.users (email, tenant)',
    );
  });

  it('refuses to build index SQL for a JSON path with more than 100 parts', () => {
    const index = indexComponent({
      indexName: 'users_deep_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget(
        'data',
        Array.from({ length: 101 }, () => 'a'),
      ),
    });

    assert.throws(
      () => format(createIndexSQL(index, identifier)),
      (error: unknown) =>
        DataError.isInstanceOf(error) &&
        error.message ===
          'Field path has 101 parts, more than the limit of 100',
    );
  });

  it('creates an index for a JSON path', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['profile', 'email']),
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      "CREATE INDEX IF NOT EXISTS users_email_idx ON audit.users ((data #>> '{profile,email}'))",
    );
  });

  it('keeps a JSON path segment containing a dot as one segment', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['user.name']),
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      'CREATE INDEX IF NOT EXISTS users_email_idx ON audit.users ((data #>> \'{"user.name"}\'))',
    );
  });

  it('renders binary and locale collations', () => {
    assert.strictEqual(
      format(SQL`name ${SQL.collation.Binary}`),
      'name COLLATE "C"',
    );
    assert.strictEqual(
      format(SQL`name ${SQL.collation.Locale('fr')}`),
      'name COLLATE "fr-x-icu"',
    );
  });

  it('creates a JSON path index with a collation', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['email'], {
        collation: SQL.collation.Binary,
      }),
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      'CREATE INDEX IF NOT EXISTS users_email_idx ON audit.users ((data #>> \'{email}\' COLLATE "C"))',
    );
  });

  it('creates a JSON path index cast to a column type', () => {
    const index = indexComponent({
      indexName: 'users_age_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['age'], {
        type: SQL.column.type.Double,
      }),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, { ...identifier, indexName: 'users_age_idx' }),
      ),
      "CREATE INDEX IF NOT EXISTS users_age_idx ON audit.users (((data #>> '{age}')::DOUBLE PRECISION))",
    );
  });

  it('creates a JSON path index on timestamps with an immutable conversion', () => {
    const index = indexComponent({
      indexName: 'users_created_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['created'], {
        type: SQL.column.type.Timestamptz,
      }),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, {
          ...identifier,
          indexName: 'users_created_idx',
        }),
      ),
      "CREATE INDEX IF NOT EXISTS users_created_idx ON audit.users ((dmb_immutable_timestamptz(data #>> '{created}')))",
    );
  });

  it('creates a JSON path index on JSON values', () => {
    const index = indexComponent({
      indexName: 'users_age_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['age'], {
        type: SQL.column.type.JSONB(),
      }),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, { ...identifier, indexName: 'users_age_idx' }),
      ),
      "CREATE INDEX IF NOT EXISTS users_age_idx ON audit.users ((data -> 'age'))",
    );
  });

  it('creates a JSON path index on nested JSON values', () => {
    const index = indexComponent({
      indexName: 'users_age_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['profile', 'age'], {
        type: SQL.column.type.JSONB(),
      }),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, { ...identifier, indexName: 'users_age_idx' }),
      ),
      "CREATE INDEX IF NOT EXISTS users_age_idx ON audit.users ((data #> '{profile,age}'))",
    );
  });

  it('creates a JSON path index on JSON values of a field with a dot in its name', () => {
    const index = indexComponent({
      indexName: 'users_age_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['user.age'], {
        type: SQL.column.type.JSONB(),
      }),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, { ...identifier, indexName: 'users_age_idx' }),
      ),
      "CREATE INDEX IF NOT EXISTS users_age_idx ON audit.users ((data -> 'user.age'))",
    );
  });

  it('rejects a collation on a JSON path index that is not text', () => {
    assert.throws(
      () =>
        jsonPathIndexTarget('data', ['age'], {
          type: SQL.column.type.Double,
          collation: SQL.collation.Binary,
        }),
      /Collation applies only to text/,
    );
  });

  it('creates a GIN index for a JSON document', () => {
    const index = indexComponent({
      indexName: 'users_document_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonDocumentIndexTarget('data'),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, {
          ...identifier,
          indexName: 'users_document_idx',
        }),
      ),
      'CREATE INDEX IF NOT EXISTS users_document_idx ON audit.users USING GIN (data)',
    );
  });

  it('creates a unique JSON document index as a btree index, not GIN', () => {
    const index = indexComponent({
      indexName: 'users_document_uq',
      columnNames: ['data'],
      isUnique: true,
      target: jsonDocumentIndexTarget('data'),
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, {
          ...identifier,
          indexName: 'users_document_uq',
        }),
      ),
      'CREATE UNIQUE INDEX IF NOT EXISTS users_document_uq ON audit.users (data)',
    );
  });

  it('passes resolved references to custom index SQL', () => {
    const index = indexComponent({
      indexName: 'users_custom_idx',
      columnNames: ['data'],
      isUnique: false,
      sql: ({ tableReference, indexReference }) =>
        SQL`CREATE INDEX ${indexReference} ON ${tableReference} USING GIN (data jsonb_path_ops)`,
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, {
          ...identifier,
          indexName: 'users_custom_idx',
        }),
      ),
      'CREATE INDEX users_custom_idx ON audit.users USING GIN (data jsonb_path_ops)',
    );
  });

  describe('names PostgreSQL would cut to 63 bytes', () => {
    const longestName = 'n'.repeat(63);
    const tooLongName = 'n'.repeat(64);
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: false,
    });

    it('accepts table, index and schema names of 63 bytes', () => {
      assert.strictEqual(
        format(
          createIndexSQL(index, {
            databaseSchemaName: longestName,
            tableName: longestName,
            indexName: longestName,
          }),
        ),
        `CREATE INDEX IF NOT EXISTS ${longestName} ON ${longestName}.${longestName} (email)`,
      );
    });

    it('rejects a table name longer than 63 bytes', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQLTableReference.from({ ...identifier, tableName: tooLongName })}`,
          ),
        new RegExp(`"${tooLongName}" is 64 bytes long`),
      );
    });

    it('rejects an index name longer than 63 bytes', () => {
      assert.throws(
        () =>
          format(
            createIndexSQL(index, { ...identifier, indexName: tooLongName }),
          ),
        new RegExp(`"${tooLongName}" is 64 bytes long`),
      );
    });

    it('rejects a schema name longer than 63 bytes', () => {
      assert.throws(
        () =>
          databaseSchemaComponent({ schemaName: tooLongName })
            .migrations()
            .flatMap((migration) => migration.sqls)
            .map(format),
        new RegExp(`"${tooLongName}" is 64 bytes long`),
      );
    });

    it('rejects renaming a table or an index to a name longer than 63 bytes', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQLRenameTable.from({
              table: SQLTableReference.from(identifier),
              newTableName: tooLongName,
            })}`,
          ),
        new RegExp(`"${tooLongName}" is 64 bytes long`),
      );
      assert.throws(
        () =>
          format(
            SQL`${SQLRenameIndex.from({
              index: SQLIndexReference.from(identifier),
              newIndexName: tooLongName,
            })}`,
          ),
        new RegExp(`"${tooLongName}" is 64 bytes long`),
      );
    });

    it('renames a table or an index whose name PostgreSQL already cut', () => {
      assert.strictEqual(
        format(
          SQL`${SQLRenameTable.from({
            table: SQLTableReference.from({
              ...identifier,
              tableName: tooLongName,
            }),
            newTableName: 'users',
          })}`,
        ),
        `ALTER TABLE audit.${tooLongName} RENAME TO users`,
      );
      assert.strictEqual(
        format(
          SQL`${SQLRenameIndex.from({
            index: SQLIndexReference.from({
              ...identifier,
              indexName: tooLongName,
            }),
            newIndexName: 'users_email_idx',
          })}`,
        ),
        `ALTER INDEX IF EXISTS audit.${tooLongName} RENAME TO users_email_idx`,
      );
    });

    it('counts bytes, not characters', () => {
      const name = 'ą'.repeat(32);

      assert.throws(
        () =>
          format(
            SQL`${SQLTableReference.from({ ...identifier, tableName: name })}`,
          ),
        new RegExp(`"${name}" is 64 bytes long`),
      );
    });
  });
});
