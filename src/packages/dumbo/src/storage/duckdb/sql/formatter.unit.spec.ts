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
