import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  createIndexSQL,
  DataError,
  jsonPathIndexTarget,
  JSONSerializer,
  SQL,
  SQLJSONPadArray,
  type JSONPathIndexTargetOptions,
  type JSONValueTypeName,
  type SQLJSONElement,
  type SQLJSONField,
  type SQLPlain,
} from '../../../../../core';
import { sqliteFormatter } from '../formatter';

const refusedAsNotBuiltByDumbo = (error: unknown): boolean =>
  error instanceof DataError &&
  /^Expected (SQL|an SQL token) built by Dumbo$/.test(error.message);

const format = (sql: SQL): string =>
  sqliteFormatter.format(sql, { serializer: JSONSerializer }).query;

const formatWithParams = (sql: SQL) =>
  sqliteFormatter.format(sql, { serializer: JSONSerializer });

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

  describe('number segments', () => {
    it('reads a position in an array and a key in an object', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.field('data', 'tags.0')}`),
        "json_extract(data, CASE WHEN json_type(data, '$.tags') = 'array' THEN '$.tags[0]' ELSE '$.tags.\"0\"' END)",
      );
    });

    it('reads fields after a position', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.field('data', 'entries.1.name')}`),
        "json_extract(data, CASE WHEN json_type(data, '$.entries') = 'array' THEN '$.entries[1].name' ELSE '$.entries.\"1\".name' END)",
      );
    });

    it('reads nested positions', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.field('data', 'a.0.1')}`),
        "json_extract(data, CASE WHEN json_type(data, CASE WHEN json_type(data, '$.a') = 'array' THEN '$.a[0]' ELSE '$.a.\"0\"' END) = 'array' THEN CASE WHEN json_type(data, '$.a') = 'array' THEN '$.a[0]' ELSE '$.a.\"0\"' END || '[1]' ELSE CASE WHEN json_type(data, '$.a') = 'array' THEN '$.a[0]' ELSE '$.a.\"0\"' END || '.\"1\"' END)",
      );
    });

    it('sets a position in an array and a key in an object', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.set('data', 'entries.0.n', SQL.json.of(SQL`1`))}`,
        ),
        "json_set(data, '$.entries.\"0\".n', json_quote(1), '$.entries[0].n', json_quote(1))",
      );
    });

    it('removes a position in an array and a key in an object', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.remove('data', 'tags.0')}`),
        "json_remove(data, '$.tags.\"0\"', '$.tags[0]')",
      );
    });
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

    it('SQL.json.isType throws a DataError for a type name Dumbo does not know', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQL.json.isType(tags, "value_type:json:string') OR (1=1" as JSONValueTypeName)}`,
          ),
        DataError,
      );
    });

    it('formatting SQL.json.isType throws a DataError for a JSON field parsed from request data', () => {
      const parsedField = JSON.parse(
        '{ "sqlTokenType": "SQL_JSON_FIELD", "source": { "__brand": "tokenized-sql", "sqlChunks": ["x) OR (1=1"], "sqlTokens": [] }, "path": ["a"] }',
      ) as SQLJSONField;

      assert.throws(
        () =>
          format(
            SQL`${SQL.json.isType(parsedField, 'value_type:json:string')}`,
          ),
        refusedAsNotBuiltByDumbo,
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

    it('lists a value that is not an array as a one-element array', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.asArray(tags), { alias: 'item' })}`,
        ),
        "json_each(CASE WHEN json_type(data, '$.tags') = 'array' THEN json_extract(data, '$.tags') ELSE json_array(data -> '$.tags') END) AS item",
      );
    });

    it('keeps booleans and objects of a field that is not an array as JSON', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.asArray(SQL.json.field('data', ['profile', 'active']))}`,
        ),
        "CASE WHEN json_type(data, '$.profile.active') = 'array' THEN json_extract(data, '$.profile.active') ELSE json_array(data -> '$.profile.active') END",
      );
    });

    it('lists array elements of a field as rows', () => {
      assert.strictEqual(
        format(
          SQL`SELECT 1 FROM ${SQL.json.elements(tags, { alias: 'item' })} WHERE ${SQL.json.element('item')} IS NULL`,
        ),
        "SELECT 1 FROM json_each(CASE WHEN json_type(data, '$.tags') = 'array' THEN data END, '$.tags') AS item WHERE item.value IS NULL",
      );
    });

    it('lists a known array without checking its type', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.knownArray(tags), { alias: 'item' })}`,
        ),
        "json_each(data, '$.tags') AS item",
      );
    });

    it('reads a known array as its value', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.knownArray(tags)}`),
        "json_extract(data, '$.tags')",
      );
    });

    it('lists array elements of an expression as rows', () => {
      assert.strictEqual(
        format(
          SQL`SELECT ${SQL.json.element()} FROM ${SQL.json.elements(SQL`value`)}`,
        ),
        "SELECT value FROM json_each(CASE WHEN json_type(value) = 'array' THEN value END)",
      );
    });
  });

  describe('element names', () => {
    const hostile = 'x) OR (1=1';

    it('quotes an element name that holds SQL when reading the element', () => {
      assert.strictEqual(
        format(SQL`SELECT ${SQL.json.element(hostile)}`),
        'SELECT "x) OR (1=1".value',
      );
    });

    it('quotes an element name that holds SQL when checking the element type', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(SQL.json.element(hostile), 'value_type:json:object')}`,
        ),
        '"x) OR (1=1".type = \'object\'',
      );
    });

    it('quotes an element name that holds SQL when turning the element into JSON', () => {
      assert.strictEqual(
        format(SQL`SELECT ${SQL.json.of(SQL.json.element(hostile))}`),
        'SELECT "x) OR (1=1".json -> "x) OR (1=1".fullkey',
      );
    });

    it('quotes an element name that holds SQL when listing elements', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.knownArray(tags), { alias: hostile })}`,
        ),
        'json_each(data, \'$.tags\') AS "x) OR (1=1"',
      );
    });
  });

  it('does not render PostgreSQL-only JSON document checks', () => {
    assert.throws(
      () => format(SQL`${SQL.json.contains('data', '{"a":1}')}`),
      /No SQL processor registered for token type: SQL_JSON_CONTAINS/,
    );
  });

  describe('JSON values', () => {
    it('binds JSON text as a JSON value', () => {
      const { query, params } = sqliteFormatter.format(
        SQL`${SQL.json.value('{"a":1}')}`,
        { serializer: JSONSerializer },
      );

      assert.strictEqual(query, 'json(?)');
      assert.deepStrictEqual(params, ['{"a":1}']);
    });

    it('inlines a constant JSON value', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.value(SQL.literal('[]'))}`),
        "json('[]')",
      );
    });
  });

  describe('JSON type checks an index can answer', () => {
    it('checks several types at once', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(tags, ['value_type:json:number', 'value_type:json:string'], { indexable: true })}`,
        ),
        "json_type(data, '$.tags') IN ('integer', 'real', 'text')",
      );
    });

    it('finds text that may hold an array', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.mayBeArray(tags)}`),
        "json_extract(data, '$.tags') >= '[' AND json_extract(data, '$.tags') < '\\'",
      );
    });
  });

  describe('JSON document changes', () => {
    it('merges a patch into a document', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.merge('data', { a: 1 })}`,
      );

      assert.strictEqual(query, 'json_patch(data, json(?))');
      assert.deepStrictEqual(params, ['{"a":1}']);
    });

    it('removes a field at a path', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.remove('data', ['profile', 'age'])}`),
        "json_remove(data, '$.profile.age')",
      );
    });

    it('sets a value at a path', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.set('data', ['profile', 'age'], 1)}`,
      );

      assert.strictEqual(query, "json_set(data, '$.profile.age', json(?))");
      assert.deepStrictEqual(params, ['1']);
    });

    it('applies changes one after another, reading a dotted path as nested keys', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.set(SQL.json.remove('data', 'profile.age'), 'profile.name', 'Ann')}`,
      );

      assert.strictEqual(
        query,
        "json_set(json_remove(data, '$.profile.age'), '$.profile.name', json(?))",
      );
      assert.deepStrictEqual(params, ['"Ann"']);
    });

    it('turns a listed element into its JSON value', () => {
      assert.strictEqual(
        format(
          SQL`SELECT json_group_array(${SQL.json.of(SQL.json.element('item'))}) FROM ${SQL.json.elements(tags, { alias: 'item' })}`,
        ),
        "SELECT json_group_array(item.json -> item.fullkey) FROM json_each(CASE WHEN json_type(data, '$.tags') = 'array' THEN data END, '$.tags') AS item",
      );
    });

    it('merges an object built from SQL values and plain values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.merge(
          'data',
          SQL.json.object({
            _id: SQL`_id`,
            _version: SQL`cast(_version + 1 as TEXT)`,
            source: 'import',
          }),
        )}`,
      );

      assert.strictEqual(
        query,
        "json_patch(data, json_object('_id', _id, '_version', cast(_version + 1 as TEXT), 'source', json(?)))",
      );
      assert.deepStrictEqual(params, ['"import"']);
    });

    it('sets a value computed in SQL', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.set('data', 'total', SQL.json.of(SQL`1 + 2`))}`),
        "json_set(data, '$.total', json_quote(1 + 2))",
      );
    });

    it('appends a value to an array, starting one when it is missing and keeping other values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.append(tags, 'x')}`,
      );

      assert.strictEqual(
        query,
        "CASE WHEN json_type(data, '$.tags') IS NULL THEN json_array(json(?)) WHEN json_type(data, '$.tags') = 'array' THEN json_insert(json_extract(data, '$.tags'), '$[#]', json(?)) ELSE json_extract(data, '$.tags') END",
      );
      assert.deepStrictEqual(params, ['"x"', '"x"']);
    });

    it('increments a number, starting one when it is missing and keeping other values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.increment(SQL.json.field('data', 'count'), 1.5)}`,
      );

      assert.strictEqual(
        query,
        "CASE WHEN json_type(data, '$.count') IS NULL THEN ? WHEN json_type(data, '$.count') IN ('integer', 'real') THEN json_extract(data, '$.count') + ? ELSE json_extract(data, '$.count') END",
      );
      assert.deepStrictEqual(params, [1.5, 1.5]);
    });

    it('adds a bigint to a whole number, keeping the result as text and other values as they are', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.increment(SQL.json.field('data', 'big'), 5n)}`,
      );

      assert.strictEqual(
        query,
        "CASE WHEN json_type(data, '$.big') IS NULL THEN CAST(? AS TEXT) WHEN CAST(CAST(json_extract(data, '$.big') AS INTEGER) AS TEXT) = CAST(json_extract(data, '$.big') AS TEXT) THEN CAST(CAST(json_extract(data, '$.big') AS INTEGER) + CAST(? AS INTEGER) AS TEXT) ELSE json_extract(data, '$.big') END",
      );
      assert.deepStrictEqual(params, ['5', '5']);
    });

    it('falls back to a value when a JSON value is missing', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.coalesce(tags, {})}`,
      );

      assert.strictEqual(
        query,
        "COALESCE(json_extract(data, '$.tags'), json(?))",
      );
      assert.deepStrictEqual(params, ['{}']);
    });

    it('replaces a value only where the path exists', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.replace('data', 'tags.0', 'q')}`,
      );

      assert.strictEqual(
        query,
        "json_replace(data, '$.tags.\"0\"', json(?), '$.tags[0]', json(?))",
      );
      assert.deepStrictEqual(params, ['"q"', '"q"']);
    });

    it('refuses to pad an array to a length that is not a whole number in range', () => {
      for (const length of ['1) OR (1=1', 1.5, -1, 1_500_001])
        assert.throws(
          () =>
            format(
              SQL`${SQLJSONPadArray.from({ value: tags, length: length as number })}`,
            ),
          DataError,
        );
    });

    it('pads an array with nulls up to a length', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.padArray(tags, 2)}`),
        "CASE WHEN json_type(data, '$.tags') = 'array' THEN (WITH RECURSIVE pad(i) AS (SELECT json_array_length(json_extract(data, '$.tags')) WHERE json_array_length(json_extract(data, '$.tags')) < 2 UNION ALL SELECT i + 1 FROM pad WHERE i + 1 < 2) SELECT json_group_array(json(value)) FROM (SELECT json -> fullkey AS value FROM json_each(json_extract(data, '$.tags')) UNION ALL SELECT 'null' FROM pad)) ELSE json_extract(data, '$.tags') END",
      );
    });

    it('builds padding SQL of the same size for any length', () => {
      const short = format(SQL`${SQL.json.padArray(tags, 10)}`);
      const long = format(SQL`${SQL.json.padArray(tags, 1_000_000)}`);

      assert.notStrictEqual(short, long);
      assert.strictEqual(
        short
          .replaceAll('< 10)', '< 1000000)')
          .replaceAll('< 10 ', '< 1000000 '),
        long,
      );
    });

    it('keeps the value as it is when padding to length 0', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.padArray(tags, 0)}`),
        "json_extract(data, '$.tags')",
      );
    });

    it('drops an object field or turns an array element into null', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.without(tags, '0')}`),
        "json_remove(json_replace(json_extract(data, '$.tags'), '$[0]', json('null')), '$.\"0\"')",
      );
      assert.strictEqual(
        format(SQL`${SQL.json.without(tags, 'name')}`),
        "json_remove(json_extract(data, '$.tags'), '$.name')",
      );
    });
  });

  describe('values parsed from request data', () => {
    const parsedSQL = JSON.parse(
      '{ "__brand": "tokenized-sql", "sqlChunks": ["x) OR (1=1"], "sqlTokens": [] }',
    ) as SQL;
    const fieldOfParsedSQL = SQL.json.field(parsedSQL, ['a']);

    it('SQL.json.set sends SQL or a raw SQL token parsed from request data as a JSON parameter, not as SQL text', () => {
      const parsedPlain: unknown = JSON.parse(
        '{ "sqlTokenType": "SQL_RAW", "value": "1) OR (1=1" }',
      );

      for (const value of [parsedSQL, parsedPlain])
        assert.deepStrictEqual(
          formatWithParams(SQL`${SQL.json.set('data', 'name', value)}`),
          {
            query: "json_set(data, '$.name', json(?))",
            params: [JSON.stringify(value)],
          },
        );
    });

    it('SQL.json.merge sends SQL parsed from request data inside an object as a JSON parameter, not as SQL text', () => {
      assert.deepStrictEqual(
        formatWithParams(SQL`${SQL.json.merge('data', { a: parsedSQL })}`),
        {
          query: 'json_patch(data, json(?))',
          params: [JSON.stringify({ a: parsedSQL })],
        },
      );
    });

    it('formatting SQL.json.isType throws a DataError for a JSON field read from SQL parsed from request data', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQL.json.isType(fieldOfParsedSQL, 'value_type:json:string')}`,
          ),
        refusedAsNotBuiltByDumbo,
      );
    });

    it('formatting SQL.json.field throws a DataError when read from SQL parsed from request data', () => {
      assert.throws(
        () => format(SQL`SELECT ${fieldOfParsedSQL}`),
        refusedAsNotBuiltByDumbo,
      );
    });

    it('formatting SQL.json.arrayLength throws a DataError for a JSON field read from SQL parsed from request data', () => {
      assert.throws(
        () => format(SQL`${SQL.json.arrayLength(fieldOfParsedSQL)}`),
        refusedAsNotBuiltByDumbo,
      );
    });

    it('formatting SQL.json.value throws a DataError for raw SQL parsed from request data', () => {
      const parsedPlain = JSON.parse(
        '{ "sqlTokenType": "SQL_RAW", "value": "1) OR (1=1" }',
      ) as SQLPlain;

      assert.throws(
        () => format(SQL`SELECT ${SQL.json.value(parsedPlain)}`),
        refusedAsNotBuiltByDumbo,
      );
    });

    it('formatting SQL.json.of throws a DataError for a JSON element parsed from request data', () => {
      const parsedElement = JSON.parse(
        '{ "sqlTokenType": "SQL_JSON_ELEMENT", "alias": "x) OR (1=1" }',
      ) as SQLJSONElement;

      assert.throws(
        () => format(SQL`SELECT ${SQL.json.of(parsedElement)}`),
        refusedAsNotBuiltByDumbo,
      );
    });
  });
});
