import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  createTableSQL,
  dumboSchema,
  JSONSerializer,
  SQL,
} from '../../../../core';
import { sqliteFormatter } from '../sql';

type User = {
  email: string;
};

const documents = dumboSchema.table('documents', {
  columns: {
    _id: dumboSchema.column('_id', SQL.column.type.Text, {
      primaryKey: true,
      notNull: true,
    }),
    data: dumboSchema.column('data', SQL.column.type.JSON<User>(), {
      notNull: true,
    }),
    metadata: dumboSchema.column(
      'metadata',
      SQL.column.type.JSON<Record<string, unknown>>(),
      {
        notNull: true,
        default: SQL.literal('{}'),
      },
    ),
    version: dumboSchema.column('version', SQL.column.type.BigInteger, {
      notNull: true,
      default: 1n,
    }),
    archived: dumboSchema.column('archived', SQL.column.type.Boolean, {
      notNull: true,
      default: false,
    }),
    created: dumboSchema.column('created', SQL.column.type.Timestamptz, {
      notNull: true,
      default: SQL.plain('CURRENT_TIMESTAMP'),
    }),
  },
  primaryKey: ['_id'],
});

describe('creating a table from a Dumbo declaration in SQLite', () => {
  it('creates SQLite DDL with text JSON storage instead of blobs', () => {
    const result = sqliteFormatter.format(createTableSQL(documents), {
      serializer: JSONSerializer,
    });

    assert.strictEqual(
      result.query,
      "CREATE TABLE IF NOT EXISTS documents (_id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT FALSE, created DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    );
    assert.deepStrictEqual(result.params, []);
    assert.strictEqual(result.query.includes('BLOB'), false);
  });

  it('writes column definitions in CREATE TABLE', () => {
    const table = dumboSchema.table('people', {
      columns: {
        id: dumboSchema.column('id', SQL.column.type.Text, {
          primaryKey: true,
        }),
        name: dumboSchema.column('name', SQL.column.type.Text),
      },
    });

    const result = sqliteFormatter.format(createTableSQL(table), {
      serializer: JSONSerializer,
    });

    assert.strictEqual(
      result.query,
      'CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT)',
    );
    assert.deepStrictEqual(result.params, []);
  });

  it('creates an unbounded VARCHAR column for the max length', () => {
    const table = dumboSchema.table('accounts', {
      columns: {
        name: dumboSchema.column('name', SQL.column.type.Varchar('max')),
        code: dumboSchema.column('code', SQL.column.type.Varchar(10)),
      },
    });

    const result = sqliteFormatter.format(createTableSQL(table), {
      serializer: JSONSerializer,
    });

    assert.strictEqual(
      result.query,
      'CREATE TABLE IF NOT EXISTS accounts (name VARCHAR, code VARCHAR (10))',
    );
  });

  it('creates a double precision column', () => {
    const table = dumboSchema.table('measurements', {
      columns: {
        reading: dumboSchema.column('reading', SQL.column.type.Double),
      },
    });

    const result = sqliteFormatter.format(createTableSQL(table), {
      serializer: JSONSerializer,
    });

    assert.strictEqual(
      result.query,
      'CREATE TABLE IF NOT EXISTS measurements (reading REAL)',
    );
  });
});
