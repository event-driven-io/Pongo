import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  createIndexSQL,
  DataError,
  DefaultDatabaseSchemaName,
  indexComponent,
  jsonDocumentIndexTarget,
  jsonPathIndexTarget,
  JSONSerializer,
  SQL,
  SQLTableReference,
} from '../../../../core';
import { sqliteFormatter } from '../sql';

const format = (sql: SQL): string =>
  sqliteFormatter.format(sql, { serializer: JSONSerializer }).query;

const identifier = {
  databaseSchemaName: 'crm',
  tableName: 'users',
  indexName: 'users_email_idx',
} satisfies Parameters<typeof createIndexSQL>[1];

describe('using Dumbo components in logical SQLite schemas', () => {
  it('resolves mapped table references from their full logical identifier', () => {
    assert.strictEqual(
      format(SQL`${SQLTableReference.from(identifier)}`),
      '"crm.users"',
    );
    assert.strictEqual(
      format(
        SQL`${SQLTableReference.from({
          ...identifier,
          databaseSchemaName: 'reporting',
        })}`,
      ),
      '"reporting.users"',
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

  it('creates an index for ordinary columns', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: true,
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      'CREATE UNIQUE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users" (email)',
    );
  });

  it('keeps table and index names longer than 63 bytes, as SQLite does not cut names', () => {
    const longName = 'n'.repeat(64);
    const index = indexComponent({
      indexName: longName,
      columnNames: ['email'],
      isUnique: false,
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, {
          databaseSchemaName: DefaultDatabaseSchemaName,
          tableName: longName,
          indexName: longName,
        }),
      ),
      `CREATE INDEX IF NOT EXISTS ${longName} ON ${longName} (email)`,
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
      'CREATE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users" (email, tenant)',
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
      'CREATE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users" (json_extract(data, \'$.profile.email\'))',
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
      'CREATE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users" (json_extract(data, \'$."user.name"\'))',
    );
  });

  it('renders the binary collation and rejects locales', () => {
    assert.strictEqual(
      format(SQL`name ${SQL.collation.Binary}`),
      'name COLLATE BINARY',
    );
    assert.throws(
      () => format(SQL`name ${SQL.collation.Locale('fr')}`),
      /SQLite supports only the binary collation/,
    );
  });

  it('keeps a JSON path index with the binary collation unchanged, as binary is the SQLite default', () => {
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
      'CREATE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users" (json_extract(data, \'$.email\'))',
    );
  });

  it('creates a JSON path index on the extracted value for every column type', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['data'],
      isUnique: false,
      target: jsonPathIndexTarget('data', ['age'], {
        type: SQL.column.type.Double,
      }),
    });

    assert.strictEqual(
      format(createIndexSQL(index, identifier)),
      'CREATE INDEX IF NOT EXISTS "crm.users_email_idx" ON "crm.users" (json_extract(data, \'$.age\'))',
    );
  });

  it('creates an index for a JSON document', () => {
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
      'CREATE INDEX IF NOT EXISTS "crm.users_document_idx" ON "crm.users" (data)',
    );
  });

  it('creates a unique JSON document index', () => {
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
      'CREATE UNIQUE INDEX IF NOT EXISTS "crm.users_document_uq" ON "crm.users" (data)',
    );
  });

  it('passes resolved references to custom index SQL', () => {
    const index = indexComponent({
      indexName: 'users_custom_idx',
      columnNames: ['data'],
      isUnique: false,
      sql: ({ tableReference, indexReference }) =>
        SQL`CREATE INDEX ${indexReference} ON ${tableReference} (data)`,
    });

    assert.strictEqual(
      format(
        createIndexSQL(index, {
          ...identifier,
          indexName: 'users_custom_idx',
        }),
      ),
      'CREATE INDEX "crm.users_custom_idx" ON "crm.users" (data)',
    );
  });
});
