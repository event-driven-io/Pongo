import { dumbo, SQL, type Dumbo } from '@event-driven-io/dumbo';
import { PostgreSQLConnectionString } from '@event-driven-io/dumbo/pg';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
} from 'vitest';
import { pongoClient, type PongoClient } from '../../../../core';
import { schemaComponentMigratorTests } from '../../../schemaComponentMigratorTests';
import { pongoDriver } from '..';

describe('PostgreSQL schema component migrator', () => {
  let postgres: StartedPostgreSqlContainer;
  let pool: Dumbo;
  let connectionString: PostgreSQLConnectionString;
  let clients: PongoClient[];
  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:18.0').start();
    connectionString = PostgreSQLConnectionString(postgres.getConnectionUri());
    pool = dumbo({ connectionString });
  });
  beforeEach(async () => {
    clients = [];
    await pool.execute.command(
      SQL`DROP SCHEMA public CASCADE; CREATE SCHEMA public`,
    );
  });
  afterEach(async () => {
    await Promise.all(clients.map((client) => client.close()));
  });
  afterAll(async () => {
    await pool?.close();
    await postgres?.stop();
  });

  it('creates a collection while another session that wrote and created one is still open', async () => {
    const client = pongoClient({
      driver: pongoDriver,
      connectionString,
      schema: { autoMigration: 'CreateOrUpdate' },
    });
    clients.push(client);
    const db = client.db();
    const users = db.collection<{ name: string }>('users');
    await users.insertOne({ name: 'Oskar' });

    await client.withSession(async (session) => {
      session.startTransaction();
      await users.insertOne({ name: 'Anita' }, { session });
      await db
        .collection<{ total: number }>('orders')
        .insertOne({ total: 10 }, { session });

      await db
        .collection<{ city: string }>('addresses')
        .insertOne({ city: 'Wroclaw' });

      await session.abortTransaction();
    });
  }, 10_000);

  const tables = async () =>
    (
      await pool.execute.query<{ name: string }>(
        SQL`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
      )
    ).rows.map(({ name }) => name);

  schemaComponentMigratorTests({
    client: (autoMigration, schema) => {
      const client = pongoClient({
        driver: pongoDriver,
        connectionString,
        schema: { autoMigration, ...schema },
      });
      clients.push(client);
      return client;
    },
    tables,
  });

  describe('on a pg pool with one connection', () => {
    let pgPool: pg.Pool;

    beforeEach(() => {
      pgPool = new pg.Pool({ connectionString, max: 1 });
    });
    afterEach(() => pgPool.end());

    schemaComponentMigratorTests({
      client: (autoMigration, schema) => {
        const client = pongoClient({
          driver: pongoDriver,
          connectionString,
          connectionOptions: { pool: pgPool },
          schema: { autoMigration, ...schema },
        });
        clients.push(client);
        return client;
      },
      tables,
    });
  });

  describe('on a supplied pg client', () => {
    let pgClient: pg.Client;

    beforeEach(async () => {
      pgClient = new pg.Client({ connectionString });
      await pgClient.connect();
    });
    afterEach(() => pgClient.end());

    schemaComponentMigratorTests({
      client: (autoMigration, schema) => {
        const client = pongoClient({
          driver: pongoDriver,
          connectionString,
          connectionOptions: { client: pgClient },
          schema: { autoMigration, ...schema },
        });
        clients.push(client);
        return client;
      },
      tables,
    });
  });
});
