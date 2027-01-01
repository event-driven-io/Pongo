import assert from 'node:assert';
import { it } from 'vitest';
import {
  DefaultDuckDBMigratorOptions,
  duckdbDumboDriver,
  DuckDBDriverType,
  type DuckDBPool,
} from '../../duckdb';
import { SQLite3DriverType } from '../../sqlite3';
import {
  dumbo,
  dumboDatabaseDriverRegistry,
  getDatabaseMetadata,
  getDefaultMigratorOptionsFromRegistry,
  SQL,
} from '../..';

it('canHandle matches only the DuckDB driver type', () => {
  assert.strictEqual(
    duckdbDumboDriver.canHandle({
      driverType: DuckDBDriverType,
      fileName: ':memory:',
    }),
    true,
  );
  assert.strictEqual(
    duckdbDumboDriver.canHandle({
      driverType: SQLite3DriverType,
      fileName: ':memory:',
    } as never),
    false,
  );
  assert.strictEqual(
    duckdbDumboDriver.canHandle({ fileName: ':memory:' }),
    false,
  );
  assert.strictEqual(
    duckdbDumboDriver.canHandle({ connectionString: ':memory:' }),
    false,
  );
});

it("a ':memory:' connection string without a driver type still opens SQLite", async () => {
  const pool = dumbo({ connectionString: ':memory:' });

  try {
    assert.strictEqual(pool.driverType, SQLite3DriverType);
    const result = await pool.execute.query(
      SQL`SELECT sqlite_version() AS version`,
    );
    assert.strictEqual(result.rows.length, 1);
  } finally {
    await pool.close();
  }
});

it('importing the duckdb entry registers the driver', async () => {
  assert.strictEqual(
    dumboDatabaseDriverRegistry.tryGet({ driverType: DuckDBDriverType }),
    duckdbDumboDriver,
  );

  const pool = dumbo({
    driverType: DuckDBDriverType,
    fileName: ':memory:',
  }) as DuckDBPool;

  try {
    assert.strictEqual(pool.driverType, DuckDBDriverType);
    const result = await pool.execute.query(SQL`SELECT 1 AS one`);
    assert.deepStrictEqual(result.rows, [{ one: 1 }]);
  } finally {
    await pool.close();
  }
});

it('dumbo opens DuckDB from a connection string with the DuckDB driver type', async () => {
  const pool = dumbo({
    driverType: DuckDBDriverType,
    connectionString: ':memory:',
  }) as DuckDBPool;

  try {
    assert.strictEqual(pool.driverType, DuckDBDriverType);
    const { rows } = await pool.execute.query(
      SQL`SELECT current_database() AS name`,
    );
    assert.deepStrictEqual(rows, [{ name: 'memory' }]);
  } finally {
    await pool.close();
  }
});

it('tableExists sees a table created through the pool', async () => {
  const pool = dumbo({
    driverType: DuckDBDriverType,
    fileName: ':memory:',
  }) as DuckDBPool;

  try {
    const metadata = getDatabaseMetadata(DuckDBDriverType);
    assert.ok(metadata);

    assert.strictEqual(await metadata.tableExists(pool.execute, 't'), false);
    await pool.execute.command(SQL`CREATE TABLE t (id BIGINT)`);

    assert.strictEqual(await metadata.tableExists(pool.execute, 't'), true);
    assert.strictEqual(
      await metadata.tableExists(pool.execute, 't', {
        databaseSchemaName: 'main',
      }),
      true,
    );
    assert.strictEqual(
      await metadata.tableExists(pool.execute, 'missing'),
      false,
    );
  } finally {
    await pool.close();
  }
});

it('migrator options are registered for DuckDB', () => {
  assert.strictEqual(
    getDefaultMigratorOptionsFromRegistry('DuckDB'),
    DefaultDuckDBMigratorOptions,
  );
  assert.strictEqual(
    duckdbDumboDriver.defaultMigratorOptions,
    DefaultDuckDBMigratorOptions,
  );
});
