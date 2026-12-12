import type { SQL } from '@event-driven-io/dumbo';
import type {
  SQLite3Connection,
  SQLiteConnectionString,
  SQLiteQueryPlan,
} from '@event-driven-io/dumbo/sqlite3';
import { describe, expectTypeOf, it } from 'vitest';
import {
  pongoClient,
  pongoSchema,
  type ExtractPongoDriverOptions,
  type PongoClient,
} from '../../../core';
import type { AnySQLitePongoClient, AnySQLitePongoDb } from '../core';
import { sqlite3Driver } from './index';

type SQLite3PongoDriverOptions = ExtractPongoDriverOptions<
  typeof sqlite3Driver
>;

describe('typing the SQLite3 Pongo driver options', () => {
  it('requires a connection string for driver-created connections', () => {
    expectTypeOf<{
      connectionString: string | SQLiteConnectionString;
    }>().toExtend<SQLite3PongoDriverOptions>();
  });

  it('allows an ambient connection without another connection string', () => {
    expectTypeOf<{
      connectionOptions: { connection: SQLite3Connection };
      connectionString: string | SQLiteConnectionString;
    }>().toExtend<SQLite3PongoDriverOptions>();
  });

  it('infers SQLite explain options and plan across db, collection, and typed schema', () => {
    const schema = pongoSchema.client({
      app: pongoSchema.db({
        collections: {
          users: pongoSchema.collection<{ _id: string; name: string }>('users'),
        },
      }),
    });

    const explainQueries = async (sql: SQL) => {
      const client = pongoClient({
        driver: sqlite3Driver,
        connectionString: ':memory:',
        schema: { definition: schema },
      });

      expectTypeOf(client).toExtend<AnySQLitePongoClient>();
      expectTypeOf(client.db()).toExtend<AnySQLitePongoDb>();
      expectTypeOf<PongoClient>().not.toExtend<AnySQLitePongoClient>();

      const dbPlan = await client.db().sql.explain(sql);
      const collectionPlan = await client
        .db()
        .collection<{ _id: string; name: string }>('users')
        .sql.explain(sql);
      const schemaPlan = await client.app.users.sql.explain(sql);

      // @ts-expect-error SQLite explain does not accept PostgreSQL-only analyze option
      await client.db().sql.explain(sql, { analyze: true });
      // @ts-expect-error SQLite explain does not accept PostgreSQL-only analyze option
      await client.app.users.sql.explain(sql, { analyze: true });

      return { dbPlan, collectionPlan, schemaPlan };
    };

    expectTypeOf(explainQueries).returns.toEqualTypeOf<
      Promise<{
        dbPlan: SQLiteQueryPlan;
        collectionPlan: SQLiteQueryPlan;
        schemaPlan: SQLiteQueryPlan;
      }>
    >();
  });
});
