import assert from 'node:assert';
import { it } from 'vitest';
import {
  createTableSQL,
  dumboSchema,
  JSONSerializer,
  SQL,
} from '../../../../core';
import { duckdbFormatter } from '.';

it('formats parameters as $1, $2 in order and keeps their values', () => {
  const { query, params } = duckdbFormatter.format(
    SQL`SELECT * FROM t WHERE a = ${'a'} AND b = ${2} AND c = ${null} AND d = ${3n}`,
    { serializer: JSONSerializer },
  );

  assert.strictEqual(
    query,
    'SELECT * FROM t WHERE a = $1 AND b = $2 AND c = $3 AND d = $4',
  );
  assert.deepStrictEqual(params, ['a', 2, null, 3n]);
});

const format = (sql: SQL) =>
  duckdbFormatter.format(sql, { serializer: JSONSerializer });

it('sends an array as one parameter', () => {
  assert.deepStrictEqual(format(SQL`SELECT unnest(${[1, 2, 3]})`), {
    query: 'SELECT unnest($1)',
    params: [[1, 2, 3]],
  });
});

it('compares a column with a list of values', () => {
  assert.deepStrictEqual(format(SQL`${SQL.in('id', [1, 2])}`), {
    query: '"id" = ANY ($1)',
    params: [[1, 2]],
  });
  assert.deepStrictEqual(
    format(SQL`${SQL.in('id', [1, 2], { mode: 'params' })}`),
    { query: '"id" IN ($1, $2)', params: [1, 2] },
  );
  assert.deepStrictEqual(format(SQL`${SQL.in('id', ['a', 'b'])}`), {
    query: '"id" IN ($1, $2)',
    params: ['a', 'b'],
  });
  assert.deepStrictEqual(
    format(SQL`${SQL.in('id', ['a', 'b'], { mode: 'native' })}`),
    { query: '"id" = ANY ($1)', params: [['a', 'b']] },
  );
  assert.deepStrictEqual(format(SQL`${SQL.in('id', [])}`), {
    query: '$1',
    params: [false],
  });
});

it('quotes every identifier, as DuckDB reserves words other databases allow', () => {
  assert.strictEqual(
    format(SQL`SELECT ${SQL.identifier('at')}, ${SQL.identifier('a"b')}`).query,
    'SELECT "at", "a""b"',
  );
});

it('writes a cast and patterns with backslash escapes', () => {
  assert.strictEqual(
    format(SQL`${SQL.cast(SQL`a`, SQL.column.type.Integer)}`).query,
    'CAST(a AS INTEGER)',
  );
  assert.deepStrictEqual(format(SQL`${SQL.like(SQL`a`, 'x%')}`), {
    query: "a LIKE $1 ESCAPE '\\'",
    params: ['x%'],
  });
  assert.deepStrictEqual(format(SQL`${SQL.like(SQL`a`, ['x%', '5\\%'])}`), {
    query: "(a LIKE $1 ESCAPE '\\' OR a LIKE $2 ESCAPE '\\')",
    params: ['x%', '5\\%'],
  });
});

it('creates a declared table with a sequence for its auto-increment column', () => {
  const { table, column } = dumboSchema;
  const { AutoIncrement, Boolean, Double, JSONB, Numeric, Timestamptz } =
    SQL.column.type;
  const measurements = table('measurements', {
    columns: {
      id: column('id', AutoIncrement({ primaryKey: true, bigint: true })),
      value: column('value', Double),
      price: column('price', Numeric),
      valid: column('valid', Boolean, { notNull: true, default: true }),
      details: column('details', JSONB()),
      taken: column('taken', Timestamptz, { unique: true }),
    },
  });

  assert.strictEqual(
    format(createTableSQL(measurements)).query,
    'CREATE SEQUENCE IF NOT EXISTS "measurements_id_seq"; ' +
      'CREATE TABLE IF NOT EXISTS "measurements" (' +
      `"id" BIGINT PRIMARY KEY NOT NULL DEFAULT nextval('"measurements_id_seq"'), ` +
      '"value" DOUBLE, "price" NUMERIC, "valid" BOOLEAN NOT NULL DEFAULT TRUE, ' +
      '"details" JSON, "taken" TIMESTAMPTZ UNIQUE); ALTER SEQUENCE "measurements_id_seq" OWNED BY "measurements"',
  );
});
