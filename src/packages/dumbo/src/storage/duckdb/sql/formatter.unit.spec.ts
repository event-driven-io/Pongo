import assert from 'node:assert';
import { it } from 'vitest';
import { JSONSerializer, SQL } from '../../../core';
import { duckdbFormatter } from './formatter';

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
    query: 'id = ANY ($1)',
    params: [[1, 2]],
  });
  assert.deepStrictEqual(
    format(SQL`${SQL.in('id', [1, 2], { mode: 'params' })}`),
    { query: 'id IN ($1, $2)', params: [1, 2] },
  );
  assert.deepStrictEqual(format(SQL`${SQL.in('id', [])}`), {
    query: '$1',
    params: [false],
  });
});
