import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { duckdbDumboDriver } from '..';
import { JSONSerializer, SQL } from '../../../core';
import { dumbo } from '../../all';
import { duckdbConnection, type DuckDBClient } from './connection';

const databases = [
  { testName: 'in-memory', file: undefined },
  { testName: 'file', file: 'test.duckdb' },
];

const wrappingSerializer: JSONSerializer = {
  serialize: (value) => JSONSerializer.serialize({ read: value }),
  deserialize: <T>(payload: string) => JSONSerializer.deserialize<T>(payload),
};

describe.each(databases)(
  'DuckDB connections of the generic pool with $testName database',
  ({ file }) => {
    let directory: string;
    let fileName: string;
    let instance: DuckDBInstance;
    let client: DuckDBClient;

    const notConnectedConnection = () =>
      duckdbConnection({
        connect: () => instance.connect(),
        serializer: JSONSerializer,
      });

    const hasTable = async (name: string) => {
      const { rows } = await dumbo({
        client,
        driver: duckdbDumboDriver,
      }).execute.query(
        SQL`SELECT 1 FROM information_schema.tables WHERE table_name = ${name}`,
      );
      return rows.length > 0;
    };

    beforeEach(async () => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
      fileName = file ? path.join(directory, file) : ':memory:';
      instance = await DuckDBInstance.fromCache(fileName);
      client = await instance.connect();
    });

    afterEach(() => {
      client.closeSync();
      instance.closeSync();
      fs.rmSync(directory, { recursive: true, force: true });
    });

    it('connects using default pool', async () => {
      const pool = dumbo({ fileName, driver: duckdbDumboDriver });
      const connection = await pool.connection();

      try {
        await connection.execute.query(SQL`SELECT 1`);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it.each([
      { name: 'a file name', options: () => ({ fileName }) },
      { name: 'a client', options: () => ({ client }) },
    ])(
      'reads and writes JSON with the serialization options given with $name',
      async ({ options }) => {
        const pool = dumbo({
          ...options(),
          serialization: { serializer: wrappingSerializer },
          driver: duckdbDumboDriver,
        });

        try {
          const { rows } = await pool.execute.query(
            SQL`SELECT ${{ id: 1 }}::JSON AS value`,
          );
          assert.deepStrictEqual(rows, [{ value: { read: { id: 1 } } }]);
        } finally {
          await pool.close();
        }
      },
    );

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
      const ambientPool = dumbo({ fileName, driver: duckdbDumboDriver });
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

    it('connects using connected ambient not-connected connection', async () => {
      const ambientConnection = notConnectedConnection();
      const pool = dumbo({
        connection: ambientConnection,
        driver: duckdbDumboDriver,
      });

      try {
        await pool.execute.query(SQL`SELECT 1`);
      } finally {
        await pool.close();
        await ambientConnection.close();
      }
    });

    it.each([
      { name: 'connected', connect: true },
      { name: 'not-connected', connect: false },
    ])(
      'connects using ambient $name connection with transaction',
      async ({ connect }) => {
        const ambientConnection = notConnectedConnection();
        if (connect) await ambientConnection.open();

        try {
          await assert.rejects(
            ambientConnection.withTransaction(async () => {
              const pool = dumbo({
                connection: ambientConnection,
                driver: duckdbDumboDriver,
              });
              await pool.execute.command(SQL`CREATE TABLE created (id INT)`);
              await pool.close();
              throw new Error('handler failed');
            }),
            /handler failed/,
          );
        } finally {
          await ambientConnection.close();
        }

        assert.strictEqual(await hasTable('created'), false);
      },
    );

    it('connects using ambient connection in withConnection scope', async () => {
      const ambientPool = dumbo({ fileName, driver: duckdbDumboDriver });
      try {
        await ambientPool.withConnection(async (ambientConnection) => {
          const pool = dumbo({
            connection: ambientConnection,
            driver: duckdbDumboDriver,
          });
          await pool.execute.query(SQL`SELECT 1`);
          await pool.close();
        });
      } finally {
        await ambientPool.close();
      }
    });

    it('connects using ambient connection in withConnection and withTransaction scope', async () => {
      const ambientPool = dumbo({ fileName, driver: duckdbDumboDriver });
      try {
        await ambientPool.withConnection((ambientConnection) =>
          ambientConnection.withTransaction<void>(async () => {
            const pool = dumbo({
              connection: ambientConnection,
              driver: duckdbDumboDriver,
            });
            await pool.execute.query(SQL`SELECT 1`);
            await pool.close();
          }),
        );
      } finally {
        await ambientPool.close();
      }
    });
  },
);
