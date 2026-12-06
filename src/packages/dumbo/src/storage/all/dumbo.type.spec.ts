import { describe, expectTypeOf, it } from 'vitest';
import type {
  AnyDumboDatabaseDriver,
  ConnectionPool,
  DumboDatabaseDriver,
  ExtractDumboDatabaseDriverOptions,
} from '../../core';
import type { pgDumboDriver, PgConnection, PgPool } from '../postgresql/pg';
import type { AnySQLiteConnection } from '../sqlite/core';
import type { d1DumboDriver } from '../sqlite/d1';
import type { D1ConnectionPool } from '../sqlite/d1';
import type { cloudflareDurableObjectSQLiteDumboDriver } from '../sqlite/durableObject';
import type { CloudflareDurableObjectSQLiteConnectionPool } from '../sqlite/durableObject';
import {
  sqlite3DumboDriver,
  type SQLite3Connection,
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
});
