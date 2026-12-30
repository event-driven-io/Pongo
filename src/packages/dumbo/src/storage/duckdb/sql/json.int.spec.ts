import assert from 'node:assert';
import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  DataError,
  DumboError,
  InvalidOperationError,
  JSONSerializer,
  SQL,
  type JSONValueTypeName,
} from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';
import { duckdbFormatter } from './formatter';

const { BigInteger, Boolean, Double, JSONB, Text, Timestamptz } =
  SQL.column.type;

const document = {
  _id: 'one',
  profile: { name: "Ann's", 'first.name': 'Ann', 'a"b/c~d': 'odd', age: 30 },
  tags: ['a', 'b;', null, { deep: [1, 2] }],
  positions: { 0: 'key zero' },
  price: 1.5,
  active: true,
  nothing: null,
  text: '[not an array',
  big: '9007199254740993',
  created: '2026-01-02T03:04:05.678Z',
};

describe('SQL.json on DuckDB', () => {
  let pool: DuckDBPool;

  beforeAll(async () => {
    pool = duckdbPool({ fileName: ':memory:' });
    await pool.execute.command(SQL`CREATE TABLE documents (data JSON)`);
    await pool.execute.command(SQL`INSERT INTO documents VALUES (${document})`);
  });

  afterAll(() => pool.close());

  const read = async (value: SQL): Promise<unknown> => {
    const { rows } = await pool.execute.query<{ value: unknown }>(
      SQL`SELECT ${value} AS value FROM documents`,
    );
    return rows[0]!.value;
  };

  const elements = async (value: Parameters<typeof SQL.json.elements>[0]) => {
    const { rows } = await pool.execute.query<{ value: unknown }>(
      SQL`SELECT ${SQL.json.element('item')} AS value FROM documents, ${SQL.json.elements(value, { alias: 'item' })}`,
    );
    return rows.map(({ value }) => value);
  };

  const json = (path: string | readonly string[]) =>
    SQL.json.field('data', path, { type: JSONB() });

  describe('reading a field', () => {
    it.each([
      { path: 'profile.name', expected: "Ann's" },
      { path: ['profile', 'first.name'], expected: 'Ann' },
      { path: ['profile', 'a"b/c~d'], expected: 'odd' },
      { path: 'tags.1', expected: 'b;' },
      { path: 'tags.3.deep.0', expected: '1' },
      { path: 'positions.0', expected: 'key zero' },
      { path: 'nothing', expected: null },
      { path: 'missing.field', expected: null },
    ])('gives $path as text', async ({ path, expected }) => {
      assert.strictEqual(
        await read(SQL`${SQL.json.field('data', path)}`),
        expected,
      );
    });

    it.each([
      {
        type: 'JSON',
        path: 'tags',
        options: { type: JSONB() },
        expected: document.tags,
      },
      { type: 'text', path: 'price', options: { type: Text }, expected: '1.5' },
      {
        type: 'a number',
        path: 'price',
        options: { type: Double },
        expected: 1.5,
      },
      {
        type: 'a bigint',
        path: 'big',
        options: { type: BigInteger },
        expected: 9007199254740993n,
      },
      {
        type: 'a boolean',
        path: 'active',
        options: { type: Boolean },
        expected: true,
      },
      {
        type: 'a date',
        path: 'created',
        options: { type: Timestamptz },
        expected: new Date(document.created),
      },
    ])('gives it as $type when asked', async ({ path, options, expected }) => {
      assert.deepStrictEqual(
        await read(SQL`${SQL.json.field('data', path, options)}`),
        expected,
      );
    });

    it('orders text by the requested language', async () => {
      const sorted = async (
        collation: ReturnType<typeof SQL.collation.Locale>,
      ) => {
        const { rows } = await pool.execute.query<{ name: string }>(
          SQL`SELECT data->>'name' AS name FROM (SELECT unnest(${[{ name: 'z' }, { name: 'ä' }, { name: 'a' }]}) AS data)
              ORDER BY ${SQL.json.field('data', 'name', { collation })}`,
        );
        return rows.map(({ name }) => name).join('');
      };

      assert.strictEqual(await sorted(SQL.collation.Locale('de-AT')), 'aäz');
      assert.strictEqual(await sorted(SQL.collation.Binary), 'azä');
    });

    it('SQL.in finds JSON and text values', async () => {
      const matches = async (condition: SQL) =>
        await read(SQL`count(*) FILTER (${condition})`);

      assert.strictEqual(
        await matches(SQL`${SQL.in(json('_id'), ['one', 'two'])}`),
        1n,
      );
      assert.strictEqual(
        await matches(SQL`${SQL.in(json('nothing'), [null])}`),
        1n,
      );
      assert.strictEqual(
        await matches(SQL`${SQL.in(json('_id'), ['two'])}`),
        0n,
      );
      assert.strictEqual(
        await matches(SQL`${SQL.in(SQL.json.field('data', '_id'), ['one'])}`),
        1n,
      );
    });
  });

  describe('checking a value', () => {
    const types: [JSONValueTypeName, string, string][] = [
      ['value_type:json:object', 'profile', 'tags'],
      ['value_type:json:array', 'tags', 'profile'],
      ['value_type:json:string', '_id', 'price'],
      ['value_type:json:number', 'price', '_id'],
      ['value_type:json:number', 'profile.age', 'active'],
      ['value_type:json:boolean', 'active', 'price'],
      ['value_type:json:null', 'nothing', 'price'],
    ];

    it.each(types)(
      '%s is the type of %s and not of %s',
      async (type, is, isNot) => {
        const isType = (path: string) =>
          read(SQL`${SQL.json.isType(SQL.json.field('data', path), type)}`);

        assert.strictEqual(await isType(is), true);
        assert.strictEqual(await isType(isNot), false);
      },
    );

    it('accepts several types and has no type for a missing field', async () => {
      const isTextOrNumber = (path: string) =>
        read(
          SQL`${SQL.json.isType(json(path), ['value_type:json:string', 'value_type:json:number'], { indexable: true })}`,
        );

      assert.strictEqual(await isTextOrNumber('price'), true);
      assert.strictEqual(await isTextOrNumber('tags'), false);
      assert.strictEqual(await isTextOrNumber('missing'), null);
    });

    it('keeps values that may be arrays', async () => {
      const mayBeArray = (path: string) =>
        read(SQL`${SQL.json.mayBeArray(SQL.json.field('data', path))}`);

      assert.strictEqual(await mayBeArray('tags'), true);
      assert.strictEqual(await mayBeArray('text'), true);
      assert.strictEqual(await mayBeArray('_id'), false);
    });
  });

  describe('listing elements', () => {
    it('lists the elements of many documents in order', async () => {
      const { rows } = await pool.execute.query<{ is_ordered: boolean }>(
        SQL`SELECT list(item.value::INTEGER) = range(0, 9000) AS is_ordered
            FROM (SELECT to_json([range * 3, range * 3 + 1, range * 3 + 2]) AS data FROM range(3000)) AS numbers,
              ${SQL.json.elements(SQL`data`, { alias: 'item' })}`,
      );

      assert.deepStrictEqual(rows, [{ is_ordered: true }]);
    });

    it('lists the elements of an array in order, with nulls', async () => {
      assert.deepStrictEqual(
        await elements(SQL.json.field('data', 'tags')),
        document.tags,
      );
      assert.deepStrictEqual(
        await elements(SQL.json.knownArray(json('tags'))),
        document.tags,
      );
    });

    it.each(['profile', 'price', 'nothing', 'missing'])(
      'lists none for %s, which is not an array',
      async (path) => {
        assert.deepStrictEqual(await elements(json(path)), []);
      },
    );

    it('lists a value that is not an array as one element when asked', async () => {
      assert.deepStrictEqual(
        await elements(SQL.json.asArray(json('profile'))),
        [document.profile],
      );
      assert.deepStrictEqual(
        await elements(SQL.json.asArray(json('tags'))),
        document.tags,
      );
    });

    it('names the rows and their column', async () => {
      const { rows } = await pool.execute.query(
        SQL`SELECT "my item"."my value" AS value FROM ${SQL.json.elements(SQL`${SQL.json.value('[1]')}`, { alias: 'my item', valueColumn: 'my value' })}`,
      );
      const withoutNames = await pool.execute.query(
        SQL`SELECT ${SQL.json.element()} AS value FROM ${SQL.json.elements(SQL`${SQL.json.value('[1]')}`)}`,
      );

      assert.deepStrictEqual(rows, [{ value: 1 }]);
      assert.deepStrictEqual(withoutNames.rows, [{ value: 1 }]);
    });

    it('counts elements', async () => {
      assert.strictEqual(
        await read(SQL`${SQL.json.arrayLength(json('tags'))}`),
        4n,
      );
    });
  });

  describe('changing a document', () => {
    const small = SQL`${SQL.json.value('{"a":1,"tags":["x","y"],"deep":{"b":2}}')}`;
    const original = { a: 1, tags: ['x', 'y'], deep: { b: 2 } };

    it('merges fields, replacing nested ones and dropping nulls', async () => {
      assert.deepStrictEqual(
        await read(
          SQL`${SQL.json.merge(small, { a: null, deep: { c: "it's" }, list: [1] })}`,
        ),
        { tags: ['x', 'y'], deep: { b: 2, c: "it's" }, list: [1] },
      );
    });

    it('merges an object built from SQL values and plain values', async () => {
      assert.deepStrictEqual(
        await read(
          SQL`${SQL.json.merge(small, SQL.json.object({ total: SQL`1 + 2`, name: 'x', list: [{ y: 1 }], "it's": SQL.json.field('data', '_id') }))}`,
        ),
        { ...original, total: 3, name: 'x', list: [{ y: 1 }], "it's": 'one' },
      );
    });

    it.each([
      { path: 'a', expected: { ...original, a: { z: 1 } } },
      {
        path: 'deep.new',
        expected: { ...original, deep: { b: 2, new: { z: 1 } } },
      },
      { path: 'tags.0', expected: { ...original, tags: [{ z: 1 }, 'y'] } },
      { path: ['a.b/c~d"'], expected: { ...original, 'a.b/c~d"': { z: 1 } } },
    ])('sets a value at $path', async ({ path, expected }) => {
      assert.deepStrictEqual(
        await read(SQL`${SQL.json.set(small, path, { z: 1 })}`),
        expected,
      );
    });

    it('sets values computed in SQL, and null instead of losing the document', async () => {
      assert.deepStrictEqual(
        await read(SQL`${SQL.json.set(small, 'a', SQL.json.of(SQL`1 + 2`))}`),
        { ...original, a: 3 },
      );
      assert.deepStrictEqual(
        await read(SQL`${SQL.json.set(small, 'a', json('missing'))}`),
        { ...original, a: null },
      );
    });

    it('removes a field, and nothing when it is missing', async () => {
      assert.deepStrictEqual(
        await read(SQL`${SQL.json.remove(small, 'deep.b')}`),
        {
          ...original,
          deep: {},
        },
      );
      assert.deepStrictEqual(
        await read(SQL`${SQL.json.remove(small, 'x.y')}`),
        original,
      );
    });

    it('replaces a value only where the path exists and the new value does', async () => {
      const replace = (path: string, value: unknown) =>
        read(SQL`${SQL.json.replace(small, path, value)}`);

      assert.deepStrictEqual(await replace('tags.1', 'q'), {
        ...original,
        tags: ['x', 'q'],
      });
      assert.deepStrictEqual(await replace('missing', 'q'), original);
      assert.deepStrictEqual(await replace('a', json('missing')), original);
    });

    it('applies changes one after another', async () => {
      assert.deepStrictEqual(
        await read(
          SQL`${SQL.json.set(SQL.json.remove(small, 'tags'), 'deep.b', 'c')}`,
        ),
        { a: 1, deep: { b: 'c' } },
      );
    });

    it('appends to an array, starts one when it is missing and keeps other values', async () => {
      const append = (path: string, value: unknown) =>
        read(SQL`${SQL.json.append(SQL.json.field('data', path), value)}`);

      assert.deepStrictEqual(await append('tags', { x: 1 }), [
        ...document.tags,
        { x: 1 },
      ]);
      assert.deepStrictEqual(await append('tags', json('missing')), [
        ...document.tags,
        null,
      ]);
      assert.deepStrictEqual(await append('missing', 'x'), ['x']);
      assert.strictEqual(await append('_id', 'x'), 'one');
    });

    it('increments a number, starts one when it is missing and keeps other values', async () => {
      const increment = (path: string, by: number | bigint) =>
        read(SQL`${SQL.json.increment(SQL.json.field('data', path), by)}`);

      assert.strictEqual(await increment('profile.age', 1), 31);
      assert.strictEqual(await increment('profile.age', -0.5), 29.5);
      assert.strictEqual(await increment('price', 1), 2.5);
      assert.strictEqual(await increment('missing', 1.5), 1.5);
      assert.strictEqual(await increment('_id', 1), 'one');
      assert.strictEqual(await increment('big', 5n), '9007199254740998');
      assert.strictEqual(await increment('missing', 5n), '5');
      assert.strictEqual(await increment('_id', 5n), 'one');
    });

    it('writes a whole number without a decimal point', async () => {
      assert.strictEqual(
        await read(SQL`${SQL.json.increment(json('profile.age'), 1)}::VARCHAR`),
        '31',
      );
    });

    it('falls back when a value is missing, not when it is null', async () => {
      const coalesce = (path: string) =>
        read(SQL`${SQL.json.coalesce(SQL.json.field('data', path), { d: 1 })}`);

      assert.deepStrictEqual(await coalesce('missing'), { d: 1 });
      assert.strictEqual(await coalesce('nothing'), null);
      assert.strictEqual(await coalesce('_id'), 'one');
    });

    it('pads an array with nulls up to a length and keeps other values', async () => {
      const pad = (path: string, length: number) =>
        read(SQL`${SQL.json.padArray(SQL.json.field('data', path), length)}`);

      assert.deepStrictEqual(await pad('tags', 6), [
        ...document.tags,
        null,
        null,
      ]);
      assert.deepStrictEqual(await pad('tags', 2), document.tags);
      assert.deepStrictEqual(await pad('tags', 0), document.tags);
      assert.strictEqual(await pad('_id', 3), 'one');
    });

    it('drops a field from an object and turns an array element into null', async () => {
      const without = (path: string, key: string) =>
        read(SQL`${SQL.json.without(SQL.json.field('data', path), key)}`);

      assert.deepStrictEqual(await without('tags', '0'), [
        null,
        ...document.tags.slice(1),
      ]);
      assert.deepStrictEqual(await without('positions', '0'), {});
      assert.deepStrictEqual(await without('tags.3', 'deep'), {});
      assert.deepStrictEqual(await without('tags', '9'), document.tags);
    });
  });

  describe('values that do not come from Dumbo', () => {
    const parsed = JSON.parse(
      '{ "__brand": "tokenized-sql", "sqlChunks": ["x) OR (1=1"], "sqlTokens": [] }',
    ) as SQL;
    const refused = (error: unknown) =>
      DumboError.isInstanceOf(error, { errorType: DataError.ErrorType });
    const format = (sql: SQL) =>
      duckdbFormatter.format(sql, { serializer: JSONSerializer });

    it('stores SQL parsed from request data as JSON', async () => {
      assert.deepStrictEqual(
        await read(
          SQL`${SQL.json.set(SQL`${SQL.json.value('{}')}`, 'a', parsed)}`,
        ),
        { a: parsed },
      );
    });

    it('refuses to read a field from SQL parsed from request data', () => {
      const field = SQL.json.field(parsed, 'a');

      assert.throws(() => format(SQL`${field}`), refused);
      assert.throws(() => format(SQL`${SQL.json.arrayLength(field)}`), refused);
    });

    it('refuses an unknown type name and a wrong array length', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQL.json.isType(json('a'), "'x' OR 1=1" as JSONValueTypeName)}`,
          ),
        refused,
      );
      assert.throws(
        () => format(SQL`${SQL.json.padArray(json('a'), 1.5)}`),
        (error) => DumboError.isInstanceOf(error),
      );
    });

    it('refuses a column type that a field cannot have', () => {
      assert.throws(
        () =>
          format(
            SQL`${SQL.json.field('data', 'a', { type: SQL.column.type.Serial })}`,
          ),
        (error) =>
          DumboError.isInstanceOf(error, {
            errorType: InvalidOperationError.ErrorType,
          }),
      );
    });
  });
});
