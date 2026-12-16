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
  type TextToken,
  type TimestamptzToken,
} from '../../../../../core';
import { pgFormatter } from '../formatter';

const refusedAsNotBuiltByDumbo = (error: unknown): boolean =>
  error instanceof DataError &&
  /^Expected (SQL|an SQL token) built by Dumbo$/.test(error.message);

const format = (sql: SQL): string =>
  pgFormatter.format(sql, { serializer: JSONSerializer }).query;

const formatWithParams = (sql: SQL) =>
  pgFormatter.format(sql, { serializer: JSONSerializer });

const tags = SQL.json.field('data', 'tags', { type: SQL.column.type.JSONB() });

describe('PostgreSQL JSON fields', () => {
  it('reads a top-level JSON value with the single-key operator', () => {
    assert.strictEqual(
      format(
        SQL`${SQL.json.field('data', ['age'], { type: SQL.column.type.JSONB() })}`,
      ),
      "data -> 'age'",
    );
  });

  it('reads a nested JSON value with the path operator', () => {
    assert.strictEqual(
      format(
        SQL`${SQL.json.field('data', ['profile', 'age'], {
          type: SQL.column.type.JSONB(),
        })}`,
      ),
      "data #> '{profile,age}'",
    );
  });

  it('reads text with the requested collation', () => {
    assert.strictEqual(
      format(
        SQL`${SQL.json.field('data', ['name'], { collation: SQL.collation.Binary })}`,
      ),
      'data #>> \'{name}\' COLLATE "C"',
    );
  });

  it('reads text without collation by default', () => {
    assert.strictEqual(
      format(SQL`${SQL.json.field('data', ['name'])}`),
      "data #>> '{name}'",
    );
  });

  it('reads a value from an SQL expression', () => {
    assert.strictEqual(
      format(
        SQL`${SQL.json.field(SQL`element.value`, ['age'], {
          type: SQL.column.type.JSONB(),
        })}`,
      ),
      "element.value -> 'age'",
    );
  });

  it('keeps a dotted key as one key', () => {
    assert.strictEqual(
      format(
        SQL`${SQL.json.field('data', ['user.age'], { type: SQL.column.type.JSONB() })}`,
      ),
      "data -> 'user.age'",
    );
  });

  describe('reads a field the same way as an index on it', () => {
    const cases: [string, readonly string[], JSONPathIndexTargetOptions][] = [
      ['text', ['profile', 'email'], {}],
      ['binary text', ['email'], { collation: SQL.collation.Binary }],
      ['JSON', ['age'], { type: SQL.column.type.JSONB() }],
      ['nested JSON', ['profile', 'age'], { type: SQL.column.type.JSONB() }],
      ['number', ['age'], { type: SQL.column.type.Double }],
      ['timestamp', ['created'], { type: SQL.column.type.Timestamptz }],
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
              databaseSchemaName: 'public',
              tableName: 'users',
              indexName: 'users_idx',
            },
          ),
        );
        const field = format(SQL`${SQL.json.field('data', path, options)}`);

        assert.ok(
          index.endsWith(`((${field}))`),
          `${index} does not read ${field}`,
        );
      });
  });

  describe('JSON value types', () => {
    it('checks the type of a JSON field', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.isType(tags, 'value_type:json:array')}`),
        "jsonb_typeof(data -> 'tags') = 'array'",
      );
    });

    it('names each JSON type as PostgreSQL does', () => {
      const types = [
        ['value_type:json:object', 'object'],
        ['value_type:json:array', 'array'],
        ['value_type:json:string', 'string'],
        ['value_type:json:number', 'number'],
        ['value_type:json:boolean', 'boolean'],
        ['value_type:json:null', 'null'],
      ] as const;

      for (const [type, name] of types)
        assert.strictEqual(
          format(SQL`${SQL.json.isType(SQL`value`, type)}`),
          `jsonb_typeof(value) = '${name}'`,
        );
    });

    it('checks the type of an array element', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(SQL.json.element('item'), 'value_type:json:object')}`,
        ),
        "jsonb_typeof(item.value) = 'object'",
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
        "jsonb_array_length(data -> 'tags')",
      );
    });

    it('lists a value that is not an array as a one-element array', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.asArray(tags), { alias: 'item' })}`,
        ),
        "jsonb_array_elements(CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN data -> 'tags' ELSE jsonb_build_array(data -> 'tags') END) AS item(value)",
      );
    });

    it('lists array elements as rows', () => {
      assert.strictEqual(
        format(
          SQL`SELECT 1 FROM ${SQL.json.elements(tags, { alias: 'item' })} WHERE ${SQL.json.element('item')} = 'null'::jsonb`,
        ),
        "SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN data -> 'tags' ELSE '[]'::jsonb END) AS item(value) WHERE item.value = 'null'::jsonb",
      );
    });

    it('lists a known array without checking its type', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.knownArray(tags), { alias: 'item' })}`,
        ),
        "jsonb_array_elements(data -> 'tags') AS item(value)",
      );
    });

    it('reads a known array as its value', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.knownArray(tags)}`),
        "data -> 'tags'",
      );
    });

    it('names the column of listed elements', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL`value`, { alias: 'item', valueColumn: 'data' })}`,
        ),
        "jsonb_array_elements(CASE WHEN jsonb_typeof(value) = 'array' THEN value ELSE '[]'::jsonb END) AS item(data)",
      );
    });
  });

  describe('membership', () => {
    it('compares a JSON field with JSON values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.in(tags, [1, 'a'])}`,
      );

      assert.strictEqual(query, "data -> 'tags' = ANY ($1::jsonb[])");
      assert.deepStrictEqual(params, [['1', '"a"']]);
    });

    it('compares a text field with text values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.in(
          SQL.json.field('data', 'name', { collation: SQL.collation.Binary }),
          ['a', 'b'],
        )}`,
      );

      assert.strictEqual(
        query,
        'data #>> \'{name}\' COLLATE "C" = ANY ($1::text[])',
      );
      assert.deepStrictEqual(params, [['a', 'b']]);
    });

    it('compares an array element with JSON values', () => {
      assert.strictEqual(
        format(SQL`${SQL.in(SQL.json.element('item'), [1])}`),
        'item.value = ANY ($1::jsonb[])',
      );
    });
  });

  describe('JSON documents', () => {
    it('checks that a document contains a JSON value', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.contains('data', '{"a":1}')}`,
      );

      assert.strictEqual(query, 'data @> $1::jsonb');
      assert.deepStrictEqual(params, ['{"a":1}']);
    });

    it('checks that a JSON path matches', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.matchesPath(tags, '$ ? (@ == 1)')}`,
      );

      assert.strictEqual(query, "data -> 'tags' @? $1::jsonpath");
      assert.deepStrictEqual(params, ['$ ? (@ == 1)']);
    });

    it('lists the values a JSON path finds as rows', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.pathValues('data', '$."a"', { alias: 'found' })}`,
        ),
        'jsonb_path_query(data, $1::jsonpath) AS found(value)',
      );
    });

    it('encodes a field path as a JSON path', () => {
      assert.strictEqual(
        SQL.json.path('profile.user name'),
        '$."profile"."user name"',
      );
      assert.strictEqual(SQL.json.path(['a.b']), '$."a.b"');
    });
  });

  describe('JSON values', () => {
    it('binds JSON text as a JSON value', () => {
      const { query, params } = formatWithParams(
        SQL`${tags} = ${SQL.json.value('{"a":1}')}`,
      );

      assert.strictEqual(query, "data -> 'tags' = $1::jsonb");
      assert.deepStrictEqual(params, ['{"a":1}']);
    });

    it('inlines a constant JSON value', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.value(SQL.literal('[]'))}`),
        "'[]'::jsonb",
      );
    });
  });

  describe('JSON type checks an index can answer', () => {
    it('checks several types at once', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(tags, ['value_type:json:array', 'value_type:json:object'])}`,
        ),
        "jsonb_typeof(data -> 'tags') IN ('array', 'object')",
      );
    });

    it('finds arrays and objects by their sort order', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(tags, ['value_type:json:array', 'value_type:json:object'], { indexable: true })}`,
        ),
        "data -> 'tags' > 'true'::jsonb",
      );
    });

    it('finds scalars by their sort order', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(
            tags,
            [
              'value_type:json:null',
              'value_type:json:string',
              'value_type:json:number',
              'value_type:json:boolean',
            ],
            { indexable: true },
          )}`,
        ),
        "data -> 'tags' <= 'true'::jsonb",
      );
    });

    it('finds values sorted below booleans by their sort order', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(
            tags,
            [
              'value_type:json:null',
              'value_type:json:string',
              'value_type:json:number',
            ],
            { indexable: true },
          )}`,
        ),
        "data -> 'tags' < 'false'::jsonb",
      );
    });

    it('refuses type sets that sort order cannot select', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQL.json.isType(tags, 'value_type:json:string', { indexable: true })}`,
          ),
        /cannot select value_type:json:string by sort order/,
      );
    });

    it('finds text that may hold an array', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.mayBeArray(
            SQL.json.field('data', 'name', { collation: SQL.collation.Binary }),
          )}`,
        ),
        "data #>> '{name}' COLLATE \"C\" LIKE '[%'",
      );
    });
  });

  describe('JSON value lists', () => {
    it('binds a list once and checks membership against it', () => {
      const list = SQL.json.list([1, 'a'], {
        alias: 'membership',
        column: 'candidates',
      });
      const { query, params } = formatWithParams(
        SQL`SELECT 1 FROM ${list} WHERE ${SQL.in(tags, list)} OR ${SQL.in(SQL.json.element('item'), list)}`,
      );

      assert.strictEqual(
        query,
        "SELECT 1 FROM (VALUES ($1::jsonb[])) AS membership(candidates) WHERE data -> 'tags' = ANY (membership.candidates) OR item.value = ANY (membership.candidates)",
      );
      assert.deepStrictEqual(params, [['1', '"a"']]);
    });

    it('quotes a list name that holds SQL where the list is defined and where SQL.in uses it', () => {
      const list = SQL.json.list([1], { alias: 't) OR (1=1', column: 'data' });

      assert.strictEqual(
        format(SQL`SELECT 1 FROM ${list} WHERE ${SQL.in('id', list)}`),
        'SELECT 1 FROM (VALUES ($1::jsonb[])) AS "t) OR (1=1"(data) WHERE id = ANY ("t) OR (1=1".data)',
      );
    });

    it('quotes a list column name that holds SQL where the list is defined and where SQL.in uses it', () => {
      const list = SQL.json.list([1], { alias: 'lst', column: 'v) OR (1=1' });

      assert.strictEqual(
        format(SQL`SELECT 1 FROM ${list} WHERE ${SQL.in('id', list)}`),
        'SELECT 1 FROM (VALUES ($1::jsonb[])) AS lst("v) OR (1=1") WHERE id = ANY (lst."v) OR (1=1")',
      );
    });

    it('writes plain list names as before', () => {
      const list = SQL.json.list([1], { alias: 'lst', column: 'data' });

      assert.strictEqual(
        format(SQL`SELECT 1 FROM ${list} WHERE ${SQL.in('id', list)}`),
        'SELECT 1 FROM (VALUES ($1::jsonb[])) AS lst(data) WHERE id = ANY (lst.data)',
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
      assert.strictEqual(
        format(
          SQL`${SQL.json.isType(SQL.json.element(hostile), 'value_type:json:object')}`,
        ),
        'jsonb_typeof("x) OR (1=1".value) = \'object\'',
      );
    });

    it('quotes element and column names that hold SQL when listing elements', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.knownArray(tags), { alias: hostile })}`,
        ),
        'jsonb_array_elements(data -> \'tags\') AS "x) OR (1=1"(value)',
      );
      assert.strictEqual(
        format(
          SQL`${SQL.json.elements(SQL.json.knownArray(tags), { alias: 'item', valueColumn: hostile })}`,
        ),
        'jsonb_array_elements(data -> \'tags\') AS item("x) OR (1=1")',
      );
    });

    it('quotes element and column names that hold SQL when listing the values a JSON path finds', () => {
      assert.strictEqual(
        format(
          SQL`${SQL.json.pathValues('data', '$."a"', { alias: hostile, valueColumn: hostile })}`,
        ),
        'jsonb_path_query(data, $1::jsonpath) AS "x) OR (1=1"("x) OR (1=1")',
      );
    });
  });

  describe('JSON document changes', () => {
    it('merges top-level fields into a document', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.merge('data', { a: 1 })}`,
      );

      assert.strictEqual(query, 'data || $1::jsonb');
      assert.deepStrictEqual(params, ['{"a":1}']);
    });

    it('removes a top-level field with the key operator', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.remove('data', ['user.name'])}`),
        "data - 'user.name'",
      );
    });

    it('removes a nested field with the path operator', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.remove('data', ['profile', 'age'])}`),
        "data #- '{profile,age}'",
      );
    });

    it('sets a value at a path, creating a missing field', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.set('data', ['profile', 'age'], 1)}`,
      );

      assert.strictEqual(
        query,
        "jsonb_set(data, '{profile,age}', $1::jsonb, true)",
      );
      assert.deepStrictEqual(params, ['1']);
    });

    it('applies changes one after another, reading a dotted path as nested keys', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.set(SQL.json.remove('data', 'profile.age'), 'profile.name', 'Ann')}`,
      );

      assert.strictEqual(
        query,
        "jsonb_set(data #- '{profile,age}', '{profile,name}', $1::jsonb, true)",
      );
      assert.deepStrictEqual(params, ['"Ann"']);
    });

    it('turns a listed element into its JSON value', () => {
      assert.strictEqual(
        format(
          SQL`SELECT jsonb_agg(${SQL.json.of(SQL.json.element('item'))}) FROM ${SQL.json.elements(tags, { alias: 'item' })}`,
        ),
        "SELECT jsonb_agg(item.value) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN data -> 'tags' ELSE '[]'::jsonb END) AS item(value)",
      );
    });

    it('merges an object built from SQL values and plain values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.merge(
          'data',
          SQL.json.object({
            _id: SQL`_id`,
            _version: SQL`(_version + 1)::text`,
            source: 'import',
          }),
        )}`,
      );

      assert.strictEqual(
        query,
        "data || jsonb_build_object('_id', _id, '_version', (_version + 1)::text, 'source', $1::jsonb)",
      );
      assert.deepStrictEqual(params, ['"import"']);
    });

    it('sets a value computed in SQL', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.set('data', 'total', SQL.json.of(SQL`1 + 2`))}`),
        "jsonb_set(data, '{total}', to_jsonb(1 + 2), true)",
      );
    });

    it('appends a value to an array, starting one when it is missing and keeping other values', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.append(tags, 'x')}`,
      );

      assert.strictEqual(
        query,
        "CASE WHEN data -> 'tags' IS NULL THEN jsonb_build_array($1::jsonb) WHEN jsonb_typeof(data -> 'tags') = 'array' THEN data -> 'tags' || jsonb_build_array($2::jsonb) ELSE data -> 'tags' END",
      );
      assert.deepStrictEqual(params, ['"x"', '"x"']);
    });

    it('increments a number, starting one when it is missing and keeping other values', () => {
      const count = SQL.json.field('data', 'count', {
        type: SQL.column.type.JSONB(),
      });
      const { query, params } = formatWithParams(
        SQL`${SQL.json.increment(count, 1.5)}`,
      );

      assert.strictEqual(
        query,
        "CASE WHEN data -> 'count' IS NULL THEN to_jsonb(($1)::NUMERIC) WHEN jsonb_typeof(data -> 'count') = 'number' THEN to_jsonb((data -> 'count')::NUMERIC + ($2)::NUMERIC) ELSE data -> 'count' END",
      );
      assert.deepStrictEqual(params, [1.5, 1.5]);
    });

    it('adds a bigint to a whole number, keeping the result as text and other values as they are', () => {
      const big = SQL.json.field('data', 'big', {
        type: SQL.column.type.JSONB(),
      });
      const { query, params } = formatWithParams(
        SQL`${SQL.json.increment(big, 5n)}`,
      );

      assert.strictEqual(
        query,
        "CASE WHEN data -> 'big' IS NULL THEN to_jsonb(($1)::TEXT) WHEN data -> 'big' #>> '{}' ~ '^-?[0-9]+$' THEN to_jsonb(((data -> 'big' #>> '{}')::BIGINT + ($2)::BIGINT)::TEXT) ELSE data -> 'big' END",
      );
      assert.deepStrictEqual(params, ['5', '5']);
    });

    it('falls back to a value when a JSON value is missing', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.coalesce(tags, {})}`,
      );

      assert.strictEqual(query, "COALESCE(data -> 'tags', $1::jsonb)");
      assert.deepStrictEqual(params, ['{}']);
    });

    it('replaces a value only where the path exists', () => {
      const { query, params } = formatWithParams(
        SQL`${SQL.json.replace('data', 'tags.0', 'q')}`,
      );

      assert.strictEqual(
        query,
        "jsonb_set_lax(data, '{tags,0}', $1::jsonb, false, 'return_target')",
      );
      assert.deepStrictEqual(params, ['"q"']);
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
        format(SQL`${SQL.json.padArray(tags, 3)}`),
        "CASE WHEN jsonb_typeof(data -> 'tags') = 'array' AND jsonb_array_length(data -> 'tags') < 3 THEN data -> 'tags' || (SELECT jsonb_agg('null'::jsonb) FROM generate_series(1, 3 - jsonb_array_length(data -> 'tags'))) ELSE data -> 'tags' END",
      );
    });

    it('drops an object field or turns an array element into null', () => {
      assert.strictEqual(
        format(SQL`${SQL.json.without(tags, '0')}`),
        "CASE WHEN jsonb_typeof(data -> 'tags') = 'array' THEN jsonb_set(data -> 'tags', '{0}', 'null'::jsonb, false) ELSE data -> 'tags' #- '{0}' END",
      );
      assert.strictEqual(
        format(SQL`${SQL.json.without(tags, 'name')}`),
        "data -> 'tags' - 'name'",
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
            query: "jsonb_set(data, '{name}', $1::jsonb, true)",
            params: [JSON.stringify(value)],
          },
        );
    });

    it('SQL.json.merge sends SQL parsed from request data inside an object as a JSON parameter, not as SQL text', () => {
      assert.deepStrictEqual(
        formatWithParams(SQL`${SQL.json.merge('data', { a: parsedSQL })}`),
        {
          query: 'data || $1::jsonb',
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

    it('formatting SQL.json.field throws a DataError for a column type parsed from request data', () => {
      const parsedType = JSON.parse(
        '{ "sqlTokenType": "SQL_COLUMN_TIMESTAMPTZ" }',
      ) as TimestamptzToken;

      assert.throws(
        () =>
          format(
            SQL`SELECT ${SQL.json.field('data', ['a'], { type: parsedType })}`,
          ),
        refusedAsNotBuiltByDumbo,
      );
    });

    it('jsonPathIndexTarget throws a DataError for a column type parsed from request data', () => {
      const parsedType = JSON.parse(
        '{ "sqlTokenType": "SQL_COLUMN_TEXT" }',
      ) as TextToken;

      assert.throws(
        () =>
          jsonPathIndexTarget('data', 'a', {
            type: parsedType,
            collation: SQL.collation.Binary,
          }),
        refusedAsNotBuiltByDumbo,
      );
    });
  });
});
