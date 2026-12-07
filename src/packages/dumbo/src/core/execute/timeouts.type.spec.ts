import { describe, expectTypeOf, it } from 'vitest';
import type {
  Connection,
  AnyConnection,
  DatabaseConnectionOptions,
  InferConnectionOptionsFromConnection,
  InferTimeoutsFromConnection,
  DatabaseTransactionOptions,
  WithConnectionOptions,
} from '../connections';
import type {
  SQLQueryOptions,
  SQLCommandOptions,
  BatchSQLCommandOptions,
  SQLExecutor,
} from './execute';
import type { SQLTimeouts } from './timeouts';
import type {
  PgClientConnection,
  PgClientConnectionOptions,
} from '../../storage/postgresql/pg';
import type {
  SQLite3Connection,
  SQLite3ConnectionOptions,
} from '../../storage/sqlite/sqlite3';
import {
  dumbo,
  schemaComponent,
  schemaComponentMigrator,
  runSQLMigrations,
  SQL,
  type MigratorOptions,
  type SchemaComponentMigrateOptions,
} from '../..';
import type { pgPool } from '../../storage/postgresql/pg';
import { pgDumboDriver, type PgTimeouts } from '../../storage/postgresql/pg';
import type { sqlite3Pool } from '../../storage/sqlite/sqlite3';
import {
  sqlite3DumboDriver,
  type SQLite3Timeouts,
} from '../../storage/sqlite/sqlite3';
import type { D1Connection } from '../../storage/sqlite/d1';
import type { CloudflareDurableObjectSQLiteConnection } from '../../storage/sqlite/durableObject';
import type {
  SQLiteCommandOptions,
  BatchSQLiteCommandOptions,
  SQLiteTransactionOptions,
} from '../../storage/sqlite/core';

const component = schemaComponent('timeouts', { migrations: () => [] });

describe('driver-specific timeout options', () => {
  it('uses the common timeout type when a connection driver is not known', () => {
    expectTypeOf<
      InferTimeoutsFromConnection<AnyConnection>
    >().toEqualTypeOf<SQLTimeouts>();
    expectTypeOf<AnyConnection['execute']>().toEqualTypeOf<
      SQLExecutor<SQLTimeouts>
    >();
    expectTypeOf<
      InferTimeoutsFromConnection<Connection>
    >().toEqualTypeOf<SQLTimeouts>();
  });
  it('accepts existing common options on every driver without adding timeout fields', () => {
    const useExistingOptions = async (
      sqlite: ReturnType<typeof sqlite3Pool>,
      postgres: ReturnType<typeof pgPool>,
      d1: D1Connection,
      query: SQLQueryOptions,
      transaction: DatabaseTransactionOptions,
      connection: WithConnectionOptions,
      migration: MigratorOptions,
      command: SQLCommandOptions,
      batch: BatchSQLCommandOptions,
      sqliteCommand: SQLiteCommandOptions,
      sqliteBatch: BatchSQLiteCommandOptions,
      sqliteTransaction: SQLiteTransactionOptions,
      componentMigration: SchemaComponentMigrateOptions,
    ) => {
      await sqlite.execute.query(SQL`SELECT 1`, query);
      await postgres.execute.query(SQL`SELECT 1`, query);
      await d1.execute.query(SQL`SELECT 1`, query);
      await sqlite.withTransaction(async () => {}, transaction);
      await sqlite.withConnection(async () => {}, connection);
      await runSQLMigrations(sqlite, [], migration);
      await sqlite.execute.command(SQL`SELECT 1`, command);
      await sqlite.execute.batchCommand([SQL`SELECT 1`], batch);
      await sqlite.execute.command(SQL`SELECT 1`, sqliteCommand);
      await sqlite.execute.batchCommand([SQL`SELECT 1`], sqliteBatch);
      await sqlite.withTransaction(async () => {}, sqliteTransaction);
      await schemaComponentMigrator({ pool: sqlite, component }).migrate(
        componentMigration,
      );
    };
    expectTypeOf(useExistingOptions).toBeFunction();
  });
  it('carries each driver connection options through the common connection type', () => {
    expectTypeOf<PgClientConnectionOptions>().toExtend<DatabaseConnectionOptions>();
    expectTypeOf<SQLite3ConnectionOptions>().toExtend<DatabaseConnectionOptions>();
    expectTypeOf<
      InferConnectionOptionsFromConnection<PgClientConnection>
    >().toEqualTypeOf<PgClientConnectionOptions>();
    expectTypeOf<
      InferConnectionOptionsFromConnection<SQLite3Connection>
    >().toEqualTypeOf<SQLite3ConnectionOptions>();
    expectTypeOf<
      InferTimeoutsFromConnection<PgClientConnection>
    >().toEqualTypeOf<PgTimeouts>();
    expectTypeOf<Connection>().toBeObject();
  });

  it('accepts the existing explicit component type argument', () => {
    const create = (pool: ReturnType<typeof pgPool>) =>
      schemaComponentMigrator<typeof component>({ pool, component });
    expectTypeOf(create).toBeFunction();
    type Options = NonNullable<
      Parameters<ReturnType<typeof create>['migrate']>[0]
    >;
    expectTypeOf<{
      timeouts: { inventedTimeout: string };
    }>().not.toExtend<Options>();
    expectTypeOf<{ timeouts: { busyMS: number } }>().not.toExtend<Options>();
  });

  it('gives common options a named numeric statement timeout', () => {
    expectTypeOf<{
      timeouts: { statementMS: number };
    }>().toExtend<SQLQueryOptions<SQLTimeouts>>();
    expectTypeOf<{
      timeouts: { inventedTimeout: string };
    }>().not.toExtend<SQLQueryOptions<SQLTimeouts>>();
    expectTypeOf<{
      timeouts: number[];
    }>().not.toExtend<DatabaseConnectionOptions>();
  });

  it('preserves PostgreSQL timeouts through the real pool, connection, transaction, and migrator', () => {
    type Pool = ReturnType<typeof pgPool>;
    type QueryOptions = NonNullable<Parameters<Pool['execute']['query']>[1]>;
    type Connection = Parameters<Parameters<Pool['withConnection']>[0]>[0];
    type TransactionOptions = NonNullable<
      Parameters<Pool['withTransaction']>[1]
    >;
    type ConnectionOptions = NonNullable<Parameters<Pool['withConnection']>[1]>;
    type BatchOptions = NonNullable<
      Parameters<Pool['execute']['batchCommand']>[1]
    >;
    type Transaction = Parameters<Parameters<Pool['withTransaction']>[0]>[0];
    type ConnectionQuery = NonNullable<
      Parameters<Connection['execute']['query']>[1]
    >;
    type TransactionQuery = NonNullable<
      Parameters<Transaction['execute']['query']>[1]
    >;
    const migrator = (pool: Pool) =>
      schemaComponentMigrator({ pool, component });
    expectTypeOf(migrator).toBeFunction();
    type MigrationOptions = NonNullable<
      Parameters<ReturnType<typeof migrator>['migrate']>[0]
    >;

    expectTypeOf<QueryOptions['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<TransactionOptions['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<ConnectionOptions['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<BatchOptions['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<ConnectionQuery['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<TransactionQuery['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<MigrationOptions['timeouts']>().toEqualTypeOf<
      PgTimeouts | undefined
    >();
    expectTypeOf<{
      timeouts: { busyMS: number };
    }>().not.toExtend<QueryOptions>();
    expectTypeOf<{
      timeouts: { busyMS: number };
    }>().not.toExtend<MigrationOptions>();
  });

  it('preserves SQLite timeouts through the real pool, connection, transaction, and migrator', () => {
    type Pool = ReturnType<typeof sqlite3Pool>;
    type QueryOptions = NonNullable<Parameters<Pool['execute']['query']>[1]>;
    type Connection = Parameters<Parameters<Pool['withConnection']>[0]>[0];
    type TransactionOptions = NonNullable<
      Parameters<Pool['withTransaction']>[1]
    >;
    type ConnectionOptions = NonNullable<Parameters<Pool['withConnection']>[1]>;
    type BatchOptions = NonNullable<
      Parameters<Pool['execute']['batchCommand']>[1]
    >;
    type Transaction = Parameters<Parameters<Pool['withTransaction']>[0]>[0];
    type ConnectionQuery = NonNullable<
      Parameters<Connection['execute']['query']>[1]
    >;
    type TransactionQuery = NonNullable<
      Parameters<Transaction['execute']['query']>[1]
    >;
    const migrator = (pool: Pool) =>
      schemaComponentMigrator({ pool, component });
    expectTypeOf(migrator).toBeFunction();
    type MigrationOptions = NonNullable<
      Parameters<ReturnType<typeof migrator>['migrate']>[0]
    >;

    expectTypeOf<QueryOptions['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<TransactionOptions['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<ConnectionOptions['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<BatchOptions['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<ConnectionQuery['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<TransactionQuery['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<MigrationOptions['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
    expectTypeOf<{
      timeouts: { lockMS: number };
    }>().not.toExtend<QueryOptions>();
    expectTypeOf<{
      timeouts: { statementMS: number };
    }>().not.toExtend<MigrationOptions>();
  });

  it('preserves driver timeouts when creating pools through dumbo', () => {
    const pg = () =>
      dumbo({
        driver: pgDumboDriver,
        connectionString: 'postgresql://localhost/test',
        timeouts: { lockMS: 50 },
      });
    const sqlite = () =>
      dumbo({
        driver: sqlite3DumboDriver,
        connectionString: ':memory:',
        timeouts: { busyMS: 50 },
      });
    expectTypeOf(pg).toBeFunction();
    expectTypeOf(sqlite).toBeFunction();
    type PgQuery = NonNullable<
      Parameters<ReturnType<typeof pg>['execute']['query']>[1]
    >;
    type SQLiteQuery = NonNullable<
      Parameters<ReturnType<typeof sqlite>['execute']['query']>[1]
    >;
    expectTypeOf<PgQuery['timeouts']>().toEqualTypeOf<PgTimeouts | undefined>();
    expectTypeOf<SQLiteQuery['timeouts']>().toEqualTypeOf<
      SQLite3Timeouts | undefined
    >();
  });

  it('does not advertise native SQLite timeouts on Cloudflare connections', () => {
    type D1Options = NonNullable<
      Parameters<D1Connection['execute']['query']>[1]
    >;
    type DurableOptions = NonNullable<
      Parameters<CloudflareDurableObjectSQLiteConnection['execute']['query']>[1]
    >;
    expectTypeOf<{ timeouts: { busyMS: number } }>().not.toExtend<D1Options>();
    expectTypeOf<{
      timeouts: { lockMS: number };
    }>().not.toExtend<DurableOptions>();
  });
});
