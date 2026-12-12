import { describe, expectTypeOf, it } from 'vitest';
import type {
  AnyConnection,
  AnyDumbo,
  AnyDumboDatabaseDriver,
  ConnectionPool,
  Dumbo,
  DumboDatabaseDriver,
  ExtractConnectionFromDriver,
  ExtractDumboDatabaseDriverOptions,
} from '../../core';
import type {
  AnyPostgreSQLConnection,
  PostgreSQLDriverType,
  PostgreSQLPool,
  PostgreSQLQueryPlan,
} from '../postgresql/core';
import type {
  PgClientConnection,
  pgDumboDriver,
  PgConnection,
  PgDriverType,
  PgNativePool,
  PgPool,
  PgPoolClientConnection,
} from '../postgresql/pg';
import type {
  AnySQLiteConnection,
  SQLiteAmbientConnectionPool,
  SQLiteDriverType,
  SQLitePool,
} from '../sqlite/core';
import type {
  D1Connection,
  D1ConnectionPool,
  d1DumboDriver,
} from '../sqlite/d1';
import type {
  CloudflareDurableObjectSQLiteConnection,
  CloudflareDurableObjectSQLiteConnectionPool,
  cloudflareDurableObjectSQLiteDumboDriver,
} from '../sqlite/durableObject';
import {
  sqlite3DumboDriver,
  type SQLite3Connection,
  type SQLite3DriverType,
  type Sqlite3Pool,
} from '../sqlite/sqlite3';
import { dumbo } from './index';

describe('typing Dumbo pools', () => {
  it('preserves the pool type of a concrete driver', () => {
    const createPool = (connection: SQLite3Connection) =>
      dumbo({ driver: sqlite3DumboDriver, connection });

    expectTypeOf(createPool).returns.toEqualTypeOf<Sqlite3Pool>();
  });

  it('preserves each generic driver pool with an explicit driver type', () => {
    const createPool = <
      Driver extends {
        dumboDriver: DumboDatabaseDriver<AnySQLiteConnection, object>;
      },
    >(
      driver: Driver,
      options: ExtractDumboDatabaseDriverOptions<Driver['dumboDriver']>,
    ) =>
      dumbo<Driver['dumboDriver']>({
        ...options,
        driver: driver.dumboDriver,
      });

    expectTypeOf(
      createPool<{ dumboDriver: typeof sqlite3DumboDriver }>,
    ).returns.toEqualTypeOf<Sqlite3Pool>();
    expectTypeOf(
      createPool<{ dumboDriver: typeof d1DumboDriver }>,
    ).returns.toEqualTypeOf<D1ConnectionPool>();
    expectTypeOf(
      createPool<{
        dumboDriver: typeof cloudflareDurableObjectSQLiteDumboDriver;
      }>,
    ).returns.toEqualTypeOf<CloudflareDurableObjectSQLiteConnectionPool>();

    type CustomPool = ConnectionPool<SQLite3Connection> & {
      custom: () => number;
    };
    type CustomDriver = DumboDatabaseDriver<
      SQLite3Connection,
      { connection: SQLite3Connection },
      CustomPool
    >;

    expectTypeOf(
      createPool<{ dumboDriver: CustomDriver }>,
    ).returns.toEqualTypeOf<CustomPool>();
  });

  it('preserves each generic driver pool through the options object', () => {
    const createPool = <Driver extends AnyDumboDatabaseDriver>(
      driver: Driver,
      options: ExtractDumboDatabaseDriverOptions<Driver>,
    ) => dumbo({ ...options, driver });

    expectTypeOf(
      createPool<typeof sqlite3DumboDriver>,
    ).returns.toEqualTypeOf<Sqlite3Pool>();
    expectTypeOf(
      createPool<typeof pgDumboDriver>,
    ).returns.toEqualTypeOf<PgPool>();
    expectTypeOf(
      createPool<typeof d1DumboDriver>,
    ).returns.toEqualTypeOf<D1ConnectionPool>();
    expectTypeOf(
      createPool<typeof cloudflareDurableObjectSQLiteDumboDriver>,
    ).returns.toEqualTypeOf<CloudflareDurableObjectSQLiteConnectionPool>();

    type CustomPool = ConnectionPool<SQLite3Connection> & {
      custom: () => number;
    };
    type CustomDriver = DumboDatabaseDriver<
      SQLite3Connection,
      { connection: SQLite3Connection },
      CustomPool
    >;

    expectTypeOf(createPool<CustomDriver>).returns.toEqualTypeOf<CustomPool>();
  });

  it('preserves a driver selected from a generic store through the options object', () => {
    const createPool = <Store extends { dumboDriver: AnyDumboDatabaseDriver }>(
      driver: Store['dumboDriver'],
      options: ExtractDumboDatabaseDriverOptions<Store['dumboDriver']>,
    ) => dumbo({ ...options, driver });

    expectTypeOf(
      createPool<{ dumboDriver: typeof sqlite3DumboDriver }>,
    ).returns.toEqualTypeOf<Sqlite3Pool>();
    expectTypeOf(
      createPool<{ dumboDriver: typeof pgDumboDriver }>,
    ).returns.toEqualTypeOf<PgPool>();
  });

  it('preserves each pool when mapped options name the generic driver type', () => {
    const createPool = <Store extends { dumboDriver: AnyDumboDatabaseDriver }>(
      options: ExtractDumboDatabaseDriverOptions<Store['dumboDriver']>,
    ) => dumbo<Store['dumboDriver']>(options);

    expectTypeOf(
      createPool<{ dumboDriver: typeof sqlite3DumboDriver }>,
    ).returns.toEqualTypeOf<Sqlite3Pool>();
    expectTypeOf(
      createPool<{ dumboDriver: typeof pgDumboDriver }>,
    ).returns.toEqualTypeOf<PgPool>();
    expectTypeOf(
      createPool<{ dumboDriver: typeof d1DumboDriver }>,
    ).returns.toEqualTypeOf<D1ConnectionPool>();
    expectTypeOf(
      createPool<{
        dumboDriver: typeof cloudflareDurableObjectSQLiteDumboDriver;
      }>,
    ).returns.toEqualTypeOf<CloudflareDurableObjectSQLiteConnectionPool>();

    type CustomPool = ConnectionPool<SQLite3Connection> & {
      custom: () => number;
    };
    type CustomDriver = DumboDatabaseDriver<
      SQLite3Connection,
      { token: string },
      CustomPool
    >;

    expectTypeOf(
      createPool<{ dumboDriver: CustomDriver }>,
    ).returns.toEqualTypeOf<CustomPool>();
  });

  it('accepts mapped options from a generic store without a required driver property', () => {
    const createPool = <Store extends { dumboDriver: AnyDumboDatabaseDriver }>(
      options: ExtractDumboDatabaseDriverOptions<Store['dumboDriver']>,
    ) => dumbo(options);

    expectTypeOf(createPool<{ dumboDriver: typeof sqlite3DumboDriver }>)
      .parameter(0)
      .toEqualTypeOf<
        ExtractDumboDatabaseDriverOptions<typeof sqlite3DumboDriver>
      >();
    expectTypeOf(createPool<{ dumboDriver: typeof pgDumboDriver }>)
      .parameter(0)
      .toEqualTypeOf<ExtractDumboDatabaseDriverOptions<typeof pgDumboDriver>>();
  });

  it('keeps concrete driver option requirements', () => {
    type CustomDriver = DumboDatabaseDriver<
      SQLite3Connection,
      { token: string },
      Sqlite3Pool
    >;
    type CustomOptions = ExtractDumboDatabaseDriverOptions<CustomDriver>;
    type SQLiteOptions = ExtractDumboDatabaseDriverOptions<
      typeof sqlite3DumboDriver
    >;

    expectTypeOf<CustomOptions>().toEqualTypeOf<{ token: string }>();
    expectTypeOf<Record<string, never>>().not.toExtend<CustomOptions>();
    expectTypeOf<{ token: number }>().not.toExtend<CustomOptions>();
    expectTypeOf<{ connection: number }>().not.toExtend<SQLiteOptions>();
  });

  it('rejects invalid connections and serialization with an explicit driver type', () => {
    type Driver = typeof sqlite3DumboDriver;

    expectTypeOf<typeof dumbo<Driver>>().toExtend<
      (options: {
        driver: Driver;
        connection: SQLite3Connection;
      }) => Sqlite3Pool
    >();
    expectTypeOf<typeof dumbo<Driver>>().not.toExtend<
      (options: { driver: Driver; connection: number }) => unknown
    >();
    expectTypeOf<typeof dumbo<Driver>>().not.toExtend<
      (options: { driver: Driver; connection: PgConnection }) => unknown
    >();
    expectTypeOf<typeof dumbo<Driver>>().not.toExtend<
      (options: {
        driver: Driver;
        connection: SQLite3Connection;
        serialization: number;
      }) => unknown
    >();
  });

  it('requires custom driver options with an explicit driver type', () => {
    type CustomPool = Sqlite3Pool & { custom: () => number };
    type CustomDriver = DumboDatabaseDriver<
      SQLite3Connection,
      { token: string },
      CustomPool
    >;

    expectTypeOf<typeof dumbo<CustomDriver>>().toExtend<
      (options: { driver: CustomDriver; token: string }) => CustomPool
    >();
    expectTypeOf<typeof dumbo<CustomDriver>>().not.toExtend<
      (options: { driver: CustomDriver }) => unknown
    >();
    expectTypeOf<typeof dumbo<CustomDriver>>().not.toExtend<
      (options: { driver: CustomDriver; token: number }) => unknown
    >();
  });

  it('matches PostgreSQL and SQLite connection families', () => {
    expectTypeOf<PgClientConnection>().toExtend<AnyPostgreSQLConnection>();
    expectTypeOf<PgPoolClientConnection>().toExtend<AnyPostgreSQLConnection>();
    expectTypeOf<PgConnection>().toExtend<AnyPostgreSQLConnection>();
    expectTypeOf<SQLite3Connection>().not.toExtend<AnyPostgreSQLConnection>();
    expectTypeOf<AnySQLiteConnection>().not.toExtend<AnyPostgreSQLConnection>();
    expectTypeOf<
      ReturnType<AnyPostgreSQLConnection['execute']['explain']>
    >().toEqualTypeOf<Promise<PostgreSQLQueryPlan>>();

    expectTypeOf<SQLite3Connection>().toExtend<AnySQLiteConnection>();
    expectTypeOf<D1Connection>().toExtend<AnySQLiteConnection>();
    expectTypeOf<CloudflareDurableObjectSQLiteConnection>().toExtend<AnySQLiteConnection>();
    expectTypeOf<PgConnection>().not.toExtend<AnySQLiteConnection>();
    expectTypeOf<AnyPostgreSQLConnection>().not.toExtend<AnySQLiteConnection>();
    expectTypeOf<
      AnySQLiteConnection['driverType']
    >().toEqualTypeOf<SQLiteDriverType>();
  });

  it('extracts connection types from drivers and keeps Dumbo and SQLitePool aliases aligned', () => {
    expectTypeOf<
      ExtractConnectionFromDriver<typeof pgDumboDriver>
    >().toEqualTypeOf<PgConnection>();
    expectTypeOf<
      ExtractConnectionFromDriver<typeof sqlite3DumboDriver>
    >().toEqualTypeOf<SQLite3Connection>();
    expectTypeOf<
      ExtractConnectionFromDriver<typeof d1DumboDriver>
    >().toEqualTypeOf<D1Connection>();
    expectTypeOf<
      ExtractConnectionFromDriver<
        typeof cloudflareDurableObjectSQLiteDumboDriver
      >
    >().toEqualTypeOf<CloudflareDurableObjectSQLiteConnection>();
    expectTypeOf<
      ExtractConnectionFromDriver<
        DumboDatabaseDriver<AnyPostgreSQLConnection, object>
      >
    >().toEqualTypeOf<AnyPostgreSQLConnection>();
    expectTypeOf<
      ExtractConnectionFromDriver<
        DumboDatabaseDriver<AnySQLiteConnection, object>
      >
    >().toEqualTypeOf<AnySQLiteConnection>();

    expectTypeOf<Dumbo>().toEqualTypeOf<ConnectionPool<AnyConnection>>();
    expectTypeOf<Dumbo<PgConnection>>().toEqualTypeOf<
      ConnectionPool<PgConnection>
    >();
    expectTypeOf<PgPool>().toExtend<PostgreSQLPool>();
    expectTypeOf<Sqlite3Pool>().not.toExtend<PostgreSQLPool>();
    expectTypeOf<Sqlite3Pool>().toExtend<SQLitePool>();
    expectTypeOf<D1ConnectionPool>().toExtend<SQLitePool>();
    expectTypeOf<CloudflareDurableObjectSQLiteConnectionPool>().toExtend<SQLitePool>();
    expectTypeOf<PgPool>().not.toExtend<SQLitePool>();
    expectTypeOf<SQLitePool<SQLite3Connection>>().toEqualTypeOf<
      ConnectionPool<SQLite3Connection>
    >();
    expectTypeOf<
      SQLiteAmbientConnectionPool<SQLite3Connection>
    >().toEqualTypeOf<ConnectionPool<SQLite3Connection>>();

    expectTypeOf<AnyDumbo>().toEqualTypeOf<Dumbo>();
    expectTypeOf<PgPool>().toExtend<AnyDumbo<PgDriverType>>();
    expectTypeOf<PgNativePool>().toExtend<AnyDumbo<PgDriverType>>();
    expectTypeOf<PgPool>().toExtend<AnyDumbo<PostgreSQLDriverType>>();
    expectTypeOf<PostgreSQLPool>().toExtend<AnyDumbo<PostgreSQLDriverType>>();
    expectTypeOf<Sqlite3Pool>().toExtend<AnyDumbo<SQLite3DriverType>>();
    expectTypeOf<Sqlite3Pool>().toExtend<AnyDumbo<SQLiteDriverType>>();
    expectTypeOf<SQLitePool>().toExtend<AnyDumbo<SQLiteDriverType>>();
    expectTypeOf<D1ConnectionPool>().toExtend<AnyDumbo<SQLiteDriverType>>();
    expectTypeOf<CloudflareDurableObjectSQLiteConnectionPool>().toExtend<
      AnyDumbo<SQLiteDriverType>
    >();
    expectTypeOf<PgPool>().not.toExtend<AnyDumbo<SQLiteDriverType>>();
    expectTypeOf<Sqlite3Pool>().not.toExtend<AnyDumbo<PostgreSQLDriverType>>();
    expectTypeOf<D1ConnectionPool>().not.toExtend<
      AnyDumbo<SQLite3DriverType>
    >();
    expectTypeOf<Dumbo>().not.toExtend<AnyDumbo<PgDriverType>>();
  });
});
