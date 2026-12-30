import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'vitest';
import { SQL } from '../../../../core';
import { sqlite3Pool } from '..';
import { streamTests } from '../../../streamTests';

describe('SQLite in memory', () => {
  streamTests({
    open: () => {
      const pool = sqlite3Pool({ fileName: ':memory:' });
      return Promise.resolve({ pool, close: () => pool.close() });
    },
  });
});

describe('SQLite in a file', () => {
  it('sees uncommitted rows when the pool streams inside its transaction', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-'));
    const pool = sqlite3Pool({ fileName: path.join(directory, 'test.db') });
    try {
      await pool.execute.command(SQL`CREATE TABLE users (id INTEGER)`);
      await pool.withTransaction(async ({ execute }) => {
        await execute.command(SQL`INSERT INTO users VALUES (1)`);
        const read: unknown[] = [];
        for await (const rows of pool.execute.stream(SQL`SELECT id FROM users`))
          read.push(...rows);
        assert.deepStrictEqual(read, [{ id: 1 }]);
      });
    } finally {
      await pool.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('lets more loops query the pool at once than it has connections', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-'));
    const pool = sqlite3Pool({ fileName: path.join(directory, 'test.db') });
    const ids = Array.from({ length: 20 }, (_, index) => index);
    try {
      const reads = await Promise.all(
        ids.map(async (id) => {
          const read: unknown[] = [];
          for await (const _ of pool.execute.stream(SQL`SELECT 1`))
            read.push(
              ...(await pool.execute.query(SQL`SELECT ${id} AS id`)).rows,
            );
          return read;
        }),
      );
      assert.deepStrictEqual(
        reads,
        ids.map((id) => [{ id }]),
      );
    } finally {
      await pool.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  streamTests({
    open: () => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-'));
      const pool = sqlite3Pool({ fileName: path.join(directory, 'test.db') });
      return Promise.resolve({
        pool,
        close: async () => {
          await pool.close();
          fs.rmSync(directory, { recursive: true, force: true });
        },
      });
    },
  });
});
