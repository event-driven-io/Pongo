import assert from 'node:assert';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { duckdbDumboDriver } from '..';
import { SQL } from '../../../core';
import { dumbo } from '../../all';
import type { DuckDBClient } from './connection';

describe('DuckDB connections of the generic pool', () => {
  let instance: DuckDBInstance;
  let client: DuckDBClient;

  beforeEach(async () => {
    instance = await DuckDBInstance.create(':memory:');
    client = await instance.connect();
  });

  afterEach(() => {
    client.closeSync();
    instance.closeSync();
  });

  it('connects using default pool', async () => {
    const pool = dumbo({ fileName: ':memory:', driver: duckdbDumboDriver });
    const connection = await pool.connection();

    try {
      await connection.execute.query(SQL`SELECT 1`);
    } finally {
      await connection.close();
      await pool.close();
    }
  });

  it('does not close a supplied client when the generic pool closes', async () => {
    const pool = dumbo({ client, driver: duckdbDumboDriver });
    const connection = await pool.connection();

    try {
      assert.strictEqual(await connection.open(), client);
      await connection.execute.query(SQL`SELECT 1`);
    } finally {
      await connection.close();
      await pool.close();
    }

    await client.run('SELECT 1');
  });

  it('does not close a supplied connection when the generic pool closes', async () => {
    const ambientPool = dumbo({
      fileName: ':memory:',
      driver: duckdbDumboDriver,
    });
    const ambientConnection = await ambientPool.connection();
    const pool = dumbo({
      connection: ambientConnection,
      driver: duckdbDumboDriver,
    });

    try {
      await pool.execute.query(SQL`SELECT 1`);
      await pool.close();

      await ambientConnection.execute.query(SQL`SELECT 1`);
    } finally {
      await ambientConnection.close();
      await ambientPool.close();
    }
  });
});
