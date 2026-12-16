import assert from 'node:assert';
import { describe, it } from 'vitest';
import {
  DefaultDatabaseSchemaName,
  type SQLIndexReference,
  type SQLTableReference,
} from '../../../../core';
import { assertThrowsDumboError } from '../../../../testing/errorAssertions';
import { sqliteIndexName, sqliteTableName } from './sqlitePhysicalNames';

describe('using logical database schemas in SQLite', () => {
  it('keeps table and index names unchanged only for the default schema', () => {
    const table = {
      databaseSchemaName: 'reporting',
      tableName: 'users',
    } satisfies Pick<SQLTableReference, 'databaseSchemaName' | 'tableName'>;
    const index = {
      ...table,
      indexName: 'users_email_idx',
    } satisfies Pick<
      SQLIndexReference,
      'databaseSchemaName' | 'tableName' | 'indexName'
    >;

    assert.strictEqual(
      sqliteTableName({
        ...table,
        databaseSchemaName: DefaultDatabaseSchemaName,
      }),
      'users',
    );
    assert.strictEqual(
      sqliteIndexName({
        ...index,
        databaseSchemaName: DefaultDatabaseSchemaName,
      }),
      'users_email_idx',
    );
    assert.strictEqual(sqliteTableName(table), 'reporting.users');
    assert.strictEqual(sqliteIndexName(index), 'reporting.users_email_idx');
  });

  it('maps tables and indexes from logical schemas to SQLite object names', () => {
    const table = {
      databaseSchemaName: 'crm',
      tableName: 'users',
    } satisfies Pick<SQLTableReference, 'databaseSchemaName' | 'tableName'>;
    const index = {
      ...table,
      indexName: 'users_email_idx',
    } satisfies Pick<
      SQLIndexReference,
      'databaseSchemaName' | 'tableName' | 'indexName'
    >;

    assert.strictEqual(sqliteTableName(table), 'crm.users');
    assert.strictEqual(sqliteIndexName(index), 'crm.users_email_idx');
  });

  it('keeps underscore-containing logical tuples distinct', () => {
    const names = [
      { databaseSchemaName: 'a', tableName: 'b_c' },
      { databaseSchemaName: 'a_b', tableName: 'c' },
      { databaseSchemaName: 'a_', tableName: '_b' },
      { databaseSchemaName: 'a__', tableName: 'b' },
    ].map(({ databaseSchemaName, tableName }) =>
      sqliteTableName({ databaseSchemaName, tableName }),
    );

    assert.strictEqual(new Set(names).size, names.length);
  });

  it('reserves dotted names in the native SQLite namespace', () => {
    assert.throws(
      () =>
        sqliteTableName({
          databaseSchemaName: DefaultDatabaseSchemaName,
          tableName: 'crm.users',
        }),
      /SQLite table names containing \. are reserved/,
    );
    assert.throws(
      () =>
        sqliteIndexName({
          databaseSchemaName: DefaultDatabaseSchemaName,
          indexName: 'users.email_idx',
        }),
      /SQLite index names containing \. are reserved/,
    );
  });

  it('keeps two distinct logical placements from folding onto one physical name', () => {
    assert.throws(
      () =>
        sqliteTableName({
          databaseSchemaName: 'crm',
          tableName: 'a.b',
        }),
      /SQLite table names containing \. are reserved/,
    );
    assert.throws(
      () =>
        sqliteTableName({
          databaseSchemaName: 'crm.a',
          tableName: 'b',
        }),
      /SQLite database schema names containing \. are reserved/,
    );
    assert.throws(
      () =>
        sqliteIndexName({
          databaseSchemaName: 'crm',
          indexName: 'a.b',
        }),
      /SQLite index names containing \. are reserved/,
    );
  });

  it('reports reserved dotted names as InvalidOperationError', () => {
    assertThrowsDumboError(
      () =>
        sqliteTableName({
          databaseSchemaName: DefaultDatabaseSchemaName,
          tableName: 'crm.users',
        }),
      {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message:
          'SQLite table names containing . are reserved for logical schema mapping',
      },
    );
    assertThrowsDumboError(
      () =>
        sqliteIndexName({
          databaseSchemaName: DefaultDatabaseSchemaName,
          indexName: 'users.email_idx',
        }),
      {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message:
          'SQLite index names containing . are reserved for logical schema mapping',
      },
    );
    assertThrowsDumboError(
      () =>
        sqliteTableName({
          databaseSchemaName: 'crm.a',
          tableName: 'b',
        }),
      {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message:
          'SQLite database schema names containing . are reserved for logical schema mapping',
      },
    );
  });
});
