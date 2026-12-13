import type { Dumbo, SQL } from '@event-driven-io/dumbo';
import type {
  PgConnection,
  PgDriverType,
  PgPool,
  PgTransactionOptions,
  PostgreSQLExplain,
  PostgreSQLQueryPlan,
} from '@event-driven-io/dumbo/pg';
import type pg from 'pg';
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
  AnyPostgreSQLPongoClient,
  AnyPostgreSQLPongoDb,
  AnyPostgreSQLPongoDriver,
} from '../core';
import { pgDriver } from './index';

type PgPongoDriverOptions = ExtractPongoDriverOptions<typeof pgDriver>;

const _connectionString = 'postgresql://localhost/connected';

describe('typing the PostgreSQL Pongo driver options', () => {
  it('takes the adopted pool type from the Dumbo driver', () => {
    expectTypeOf<
      NonNullable<PgPongoDriverOptions['pool']>
    >().toExtend<PgPool>();
    expectTypeOf<PgPool>().toExtend<
      NonNullable<PgPongoDriverOptions['pool']>
    >();
  });

  it('takes the connection options from the Dumbo driver', () => {
    expectTypeOf<{
      connectionString: typeof _connectionString;
      connectionOptions: { transactionOptions: PgTransactionOptions };
    }>().toExtend<PgPongoDriverOptions>();

    expectTypeOf<{
      connectionString: typeof _connectionString;
      connectionOptions: { pool: pg.Pool };
    }>().toExtend<PgPongoDriverOptions>();

    expectTypeOf<{
      connectionString: typeof _connectionString;
      connectionOptions: { client: pg.Client };
    }>().toExtend<PgPongoDriverOptions>();

    expectTypeOf<{
      connectionString: typeof _connectionString;
      connectionOptions: { connection: PgConnection };
    }>().toExtend<PgPongoDriverOptions>();
  });

  it('allows an ambient connection without another connection string', () => {
    expectTypeOf<{
      connectionOptions: { connection: PgConnection };
    }>().toExtend<PgPongoDriverOptions>();
  });

  it('takes a Dumbo pool in the dedicated pool option', () => {
    expectTypeOf<{
      connectionString: typeof _connectionString;
      pool: PgPool;
    }>().toExtend<PgPongoDriverOptions>();
  });

  it('rejects a Dumbo pool passed as connection options', () => {
    expectTypeOf<{
      connectionString: typeof _connectionString;
      connectionOptions: { pool: PgPool };
    }>().not.toExtend<PgPongoDriverOptions>();
  });

  it('rejects a pool combined with connection options', () => {
    expectTypeOf<{
      pool: PgPool;
      connectionOptions: { transactionOptions: PgTransactionOptions };
    }>().not.toExtend<PgPongoDriverOptions>();
  });

  it('rejects a native pg pool in the dedicated pool option', () => {
    expectTypeOf<{ pool: pg.Pool }>().not.toExtend<PgPongoDriverOptions>();
  });

  it('rejects a pool that is not a PostgreSQL one', () => {
    expectTypeOf<{ pool: Dumbo }>().not.toExtend<PgPongoDriverOptions>();
    expectTypeOf<PgPool>().toExtend<
      PongoCollectionOptions<PongoDocument, PgDriverType>['pool']
    >();
    expectTypeOf<Dumbo>().not.toExtend<
      PongoCollectionOptions<PongoDocument, PgDriverType>['pool']
    >();
  });

  it('infers PostgreSQL explain options and plan across db, collection, and typed schema', () => {
    const schema = pongoSchema.client({
      app: pongoSchema.db({
        collections: {
          users: pongoSchema.collection<{ _id: string; name: string }>('users'),
        },
      }),
    });

    const explainQueries = async (sql: SQL) => {
      const client = pongoClient({
        driver: pgDriver,
        connectionString: _connectionString,
        schema: { definition: schema },
      });

      expectTypeOf(client).toExtend<AnyPostgreSQLPongoClient>();
      expectTypeOf(client.db()).toExtend<AnyPostgreSQLPongoDb>();
      expectTypeOf<PongoClient>().not.toExtend<AnyPostgreSQLPongoClient>();

      const dbPlan = await client.db().sql.explain(sql, {
        analyze: true,
        buffers: true,
      });
      const collection = client
        .db()
        .collection<{ _id: string; name: string }>('users');
      const collectionPlan = await collection.sql.explain(sql, {
        analyze: true,
        buffers: true,
      });
      const renamedPlan = await (
        await collection.rename('users_v2')
      ).sql.explain(sql, { analyze: true, buffers: true });
      const schemaPlan = await client.app.users.sql.explain(sql, {
        analyze: true,
        buffers: true,
      });

      return { dbPlan, collectionPlan, renamedPlan, schemaPlan };
    };

    expectTypeOf(explainQueries).returns.toEqualTypeOf<
      Promise<{
        dbPlan: PostgreSQLQueryPlan;
        collectionPlan: PostgreSQLQueryPlan;
        renamedPlan: PostgreSQLQueryPlan;
        schemaPlan: PostgreSQLQueryPlan;
      }>
    >();

    const directCollectionPlan = async (
      options: PongoCollectionOptions<
        { _id: string; name: string },
        PgDriverType,
        { _id: string; name: string },
        PostgreSQLExplain
      >,
      sql: SQL,
    ) => pongoCollection(options).sql.explain(sql, { analyze: true });

    expectTypeOf(directCollectionPlan).returns.toEqualTypeOf<
      Promise<PostgreSQLQueryPlan>
    >();
  });

  it('is a PostgreSQL Pongo driver', () => {
    expectTypeOf(pgDriver).toExtend<AnyPostgreSQLPongoDriver>();
    expectTypeOf<AnyPongoDriver>().not.toExtend<AnyPostgreSQLPongoDriver>();
  });
});
