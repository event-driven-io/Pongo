import { describe, expectTypeOf, it } from 'vitest';
import type {
  AnyDumboDatabaseDriver,
  ConnectionPool,
  DumboDatabaseDriver,
  ExtractDumboDatabaseDriverOptions,
  JSONSerializationOptions,
} from '../../core';
import type { pgDumboDriver, PgPool } from '../postgresql/pg';
import type { AnySQLiteConnection } from '../sqlite/core';
import type { d1DumboDriver } from '../sqlite/d1';
import type { D1ConnectionPool } from '../sqlite/d1';
import type { cloudflareDurableObjectSQLiteDumboDriver } from '../sqlite/durableObject';
import type { CloudflareDurableObjectSQLiteConnectionPool } from '../sqlite/durableObject';
import {
  sqlite3DumboDriver,
  type SQLite3Connection,
  type SQLite3DumboOptions,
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

  it('preserves each generic driver pool when the driver is passed separately', () => {
    const createPool = <Driver extends AnyDumboDatabaseDriver>(
      driver: Driver,
      options: ExtractDumboDatabaseDriverOptions<Driver>,
    ) => dumbo(driver, options);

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

  it('preserves a nested generic driver pool when the driver is passed separately', () => {
    const createPool = <Driver extends { dumboDriver: AnyDumboDatabaseDriver }>(
      driver: Driver,
      options: ExtractDumboDatabaseDriverOptions<Driver['dumboDriver']>,
    ) => {
      const databaseDriver: Driver['dumboDriver'] = driver.dumboDriver;
      return dumbo(databaseDriver, options);
    };

    expectTypeOf(
      createPool<{ dumboDriver: typeof pgDumboDriver }>,
    ).returns.toEqualTypeOf<PgPool>();
    expectTypeOf(
      createPool<{ dumboDriver: typeof sqlite3DumboDriver }>,
    ).returns.toEqualTypeOf<Sqlite3Pool>();
  });

  it('keeps connection and serialization options tied to the separate driver', () => {
    expectTypeOf(dumbo<typeof sqlite3DumboDriver>)
      .toBeCallableWith(sqlite3DumboDriver, { fileName: ':memory:' })
      .parameter(1)
      .toEqualTypeOf<SQLite3DumboOptions & JSONSerializationOptions>();
  });
});
