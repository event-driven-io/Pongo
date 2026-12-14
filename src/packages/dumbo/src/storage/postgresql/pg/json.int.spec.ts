import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDumboDriver } from '.';
import { dumbo, type Dumbo } from '../../..';
import { SQL } from '../../../core';
import { PostgreSQLConnectionString } from '../core';

describe('PostgreSQL JSON', () => {
  let pool: Dumbo;
  let database: SharedPostgreSQLDatabase;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    pool = dumbo({
      connectionString: PostgreSQLConnectionString(database.connectionString),
      driver: pgDumboDriver,
    });
  });

  afterAll(async () => {
    await pool.close();
    await database.close();
  });

  const elementsOf = async (json: string) => {
    const { rows } = await pool.execute.query<{ value: unknown }>(
      SQL`SELECT ${SQL.json.element('item')} AS value FROM ${SQL.json.elements(SQL`${SQL.json.value(json)}`, { alias: 'item' })}`,
    );
    return rows.map(({ value }) => value);
  };

  const fieldElementsOf = async (json: string) => {
    const { rows } = await pool.execute.query<{ value: unknown }>(
      SQL`SELECT ${SQL.json.element('item')} AS value FROM (SELECT ${SQL.json.value(json)} AS data) AS document, ${SQL.json.elements(SQL.json.field(SQL`document.data`, 'tags', { type: SQL.column.type.JSONB() }), { alias: 'item' })}`,
    );
    return rows.map(({ value }) => value);
  };

  it('lists the elements of an array', async () => {
    expect(await elementsOf('[1, "a", {"b": 2}]')).toEqual([1, 'a', { b: 2 }]);
  });

  it.each(['{"a": 1}', '5', '"text"', 'null'])(
    'lists no elements of %s, which is not an array',
    async (json) => {
      expect(await elementsOf(json)).toEqual([]);
    },
  );

  it('lists the elements of an array field', async () => {
    expect(await fieldElementsOf('{"tags": [1, "a", 2]}')).toEqual([1, 'a', 2]);
  });

  it.each(['{"tags": {"a": 1}}', '{"tags": 5}', '{"tags": null}', '{}'])(
    'lists no elements of the field in %s, which is not an array',
    async (json) => {
      expect(await fieldElementsOf(json)).toEqual([]);
    },
  );
});
