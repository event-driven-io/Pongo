import { describe, expectTypeOf, it } from 'vitest';
import type { ConnectionPool } from '../../../../core';
import type { D1Connection } from '../../d1';
import type { CloudflareDurableObjectSQLiteConnection } from '../../durableObject';
import type { SQLite3Connection } from '../../sqlite3';
import type { AnySQLiteConnection } from '../connections';
import { sqliteAmbientConnectionPool } from './pool';

describe('typing ambient SQLite pools', () => {
  it('preserves the inferred connection type', () => {
    const createPool = (connection: SQLite3Connection) =>
      sqliteAmbientConnectionPool({
        driverType: connection.driverType,
        connection,
      });

    expectTypeOf(createPool).returns.toEqualTypeOf<
      ConnectionPool<SQLite3Connection>
    >();
  });

  it('accepts an explicit connection type', () => {
    const createPool = (connection: SQLite3Connection) =>
      sqliteAmbientConnectionPool<SQLite3Connection>({
        driverType: connection.driverType,
        connection,
      });

    expectTypeOf(createPool).returns.toEqualTypeOf<
      ConnectionPool<SQLite3Connection>
    >();
  });

  it('preserves each connection type through generic callers', () => {
    const createPool = <Connection extends AnySQLiteConnection>(options: {
      driverType: Connection['driverType'];
      connection: Connection;
    }) => sqliteAmbientConnectionPool(options);

    expectTypeOf(createPool<SQLite3Connection>).returns.toEqualTypeOf<
      ConnectionPool<SQLite3Connection>
    >();
    expectTypeOf(createPool<D1Connection>).returns.toEqualTypeOf<
      ConnectionPool<D1Connection>
    >();
    expectTypeOf(
      createPool<CloudflareDurableObjectSQLiteConnection>,
    ).returns.toEqualTypeOf<
      ConnectionPool<CloudflareDurableObjectSQLiteConnection>
    >();
  });

  it('rejects values that are not connections', () => {
    type Options = Parameters<typeof sqliteAmbientConnectionPool>[0];

    expectTypeOf<{
      driverType: 'SQLite:sqlite3';
      connection: number;
    }>().not.toExtend<Options>();
    expectTypeOf<{
      driverType: 'SQLite:sqlite3';
      connection: 'SQLite:sqlite3';
    }>().not.toExtend<Options>();
  });
});
