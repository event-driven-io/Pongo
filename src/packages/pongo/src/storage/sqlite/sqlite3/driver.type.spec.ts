import type { Dumbo, SQL } from '@event-driven-io/dumbo';
import type {
  SQLite3Connection,
  SQLite3DriverType,
  SQLiteConnectionString,
  SQLiteExplain,
  SQLiteQueryPlan,
  Sqlite3Pool,
} from '@event-driven-io/dumbo/sqlite3';
import { describe, expectTypeOf, it } from 'vitest';
import {
  pongoClient,
  pongoCollection,
  pongoSchema,
  type ExtractPongoDriverOptions,
  type PongoClient,
  type PongoCollectionOptions,
  type AnyPongoDriver,
  type PongoDocument,
} from '../../../core';
import type {
  AnySQLitePongoClient,
  AnySQLitePongoDb,
  AnySQLitePongoDriver,
} from '../core';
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
    expectTypeOf<Sqlite3Pool>().toExtend<
      PongoCollectionOptions<PongoDocument, SQLite3DriverType>['pool']
    >();
    expectTypeOf<Dumbo>().not.toExtend<
      PongoCollectionOptions<PongoDocument, SQLite3DriverType>['pool']
    >();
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
      const collection = client
        .db()
        .collection<{ _id: string; name: string }>('users');
      const collectionPlan = await collection.sql.explain(sql);
      const renamedPlan = await (
        await collection.rename('users_v2')
      ).sql.explain(sql);
      const schemaPlan = await client.app.users.sql.explain(sql);

      // @ts-expect-error SQLite explain does not accept PostgreSQL-only analyze option
      await client.db().sql.explain(sql, { analyze: true });
      // @ts-expect-error SQLite explain does not accept PostgreSQL-only analyze option
      await client.app.users.sql.explain(sql, { analyze: true });

      return { dbPlan, collectionPlan, renamedPlan, schemaPlan };
    };

    expectTypeOf(explainQueries).returns.toEqualTypeOf<
      Promise<{
        dbPlan: SQLiteQueryPlan;
        collectionPlan: SQLiteQueryPlan;
        renamedPlan: SQLiteQueryPlan;
        schemaPlan: SQLiteQueryPlan;
      }>
    >();

    const directCollectionPlan = async (
      options: PongoCollectionOptions<
        { _id: string; name: string },
        SQLite3DriverType,
        { _id: string; name: string },
        SQLiteExplain
      >,
      sql: SQL,
    ) => pongoCollection(options).sql.explain(sql);

    expectTypeOf(directCollectionPlan).returns.toEqualTypeOf<
      Promise<SQLiteQueryPlan>
    >();
  });

  it('is a SQLite Pongo driver', () => {
    expectTypeOf(sqlite3Driver).toExtend<AnySQLitePongoDriver>();
    expectTypeOf<AnyPongoDriver>().not.toExtend<AnySQLitePongoDriver>();
  });
});
