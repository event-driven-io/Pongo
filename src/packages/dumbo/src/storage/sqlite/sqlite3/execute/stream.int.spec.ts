import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe } from 'vitest';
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
