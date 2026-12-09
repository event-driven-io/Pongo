import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  createIndexSQL,
  jsonPathIndexTarget,
  JSONSerializer,
  SQL,
  type JSONPathIndexTargetOptions,
} from '../../../../../core';
import { sqliteFormatter } from '../formatter';

const format = (sql: SQL): string =>
  sqliteFormatter.format(sql, { serializer: JSONSerializer }).query;

const tags = SQL.json.field('data', 'tags');

describe('SQLite JSON fields', () => {
  it('reads a nested value with a JSON path', () => {
    assert.strictEqual(
      format(SQL`${SQL.json.field('data', ['profile', 'age'])}`),
      "json_extract(data, '$.profile.age')",
    );
  });

  it('keeps a dotted key as one key', () => {
    assert.strictEqual(
      format(SQL`${SQL.json.field('data', ['user.age'])}`),
      'json_extract(data, \'$."user.age"\')',
    );
  });

  it('reads a value from an SQL expression', () => {
    assert.strictEqual(
      format(SQL`${SQL.json.field(SQL`element.value`, ['age'])}`),
      "json_extract(element.value, '$.age')",
    );
  });

  describe('reads a field the same way as an index on it', () => {
    const cases: [string, readonly string[], JSONPathIndexTargetOptions][] = [
      ['text', ['profile', 'email'], {}],
      ['binary text', ['email'], { collation: SQL.collation.Binary }],
      ['JSON', ['age'], { type: SQL.column.type.JSONB() }],
      ['number', ['age'], { type: SQL.column.type.Double }],
    ];

    for (const [name, path, options] of cases)
      it(name, () => {
        const index = format(
          createIndexSQL(
            {
              columnNames: [],
              isUnique: false,
              target: jsonPathIndexTarget('data', path, options),
            },
            {
              databaseSchemaName: 'main',
              tableName: 'users',
              indexName: 'users_idx',
            },
          ),
        );
        const field = format(SQL`${SQL.json.field('data', path, options)}`);

        assert.ok(
          index.endsWith(`(${field})`),
          `${index} does not read ${field}`,
        );
      });
  });

  describe('JSON value types', () => {
    it('checks the type of a JSON field without extracting it', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.isType(tags, 'value_type:json:array')}`),
        "json_type(data, '$.tags') = 'array'",
      );
    });

    it('names each JSON type as SQLite does', () => {
      const types = [
        ['value_type:json:object', "= 'object'"],
        ['value_type:json:array', "= 'array'"],
        ['value_type:json:string', "= 'text'"],
        ['value_type:json:number', "IN ('integer', 'real')"],
        ['value_type:json:boolean', "IN ('true', 'false')"],
        ['value_type:json:null', "= 'null'"],
      ] as const;

      for (const [type, check] of types)
        assert.strictEqual(
          format(SQL`${SQL.json.isType(SQL`value`, type)}`),
          `json_type(value) ${check}`,
        );
    });

    it('checks the type of an array element by its type column', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(SQL.json.element('item'), 'value_type:json:number')}`,
        ),
        "item.type IN ('integer', 'real')",
      );
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(SQL.json.element(), 'value_type:json:object')}`,
        ),
        "type = 'object'",
      );
    });
  });

  describe('JSON arrays', () => {
    it('counts array elements', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.arrayLength(tags)}`),
        "json_array_length(json_extract(data, '$.tags'))",
      );
    });

    it('lists array elements of a field as rows', () => {
      assert.strictEqual(
        format(
          SQL`SELECT 1 FROM ${SQL.json.elements(tags, { alias: 'item' })} WHERE ${SQL.json.element('item')} IS NULL`,
        ),
        "SELECT 1 FROM json_each(data, '$.tags') AS item WHERE item.value IS NULL",
      );
    });

    it('lists array elements of an expression as rows', () => {
      assert.strictEqual(
        format(
          SQL`SELECT ${SQL.json.element()} FROM ${SQL.json.elements(SQL`value`)}`,
        ),
        'SELECT value FROM json_each(value)',
      );
    });
  });

  it('does not render PostgreSQL-only JSON document checks', () => {
    assert.throws(
      () => format(SQL`${SQL.json.contains('data', '{"a":1}')}`),
      /No SQL processor registered for token type: SQL_JSON_CONTAINS/,
    );
  });
});
