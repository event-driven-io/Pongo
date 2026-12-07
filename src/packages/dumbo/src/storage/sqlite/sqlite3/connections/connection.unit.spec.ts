import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  JSONSerializer,
  SQL,
  type QueryResult,
  type QueryResultRow,
} from '../../../../core';
import type { SQLiteClient } from '../../core';
import { sqlite3Connection } from './connection';

describe('provided SQLite client compatibility', () => {
  it('preserves the client and the receiver of its methods without timeout options', async () => {
    const client: SQLiteClient = {
      connect: () => Promise.resolve(),
      close: () => Promise.resolve(),
      query<Result extends QueryResultRow>(): Promise<QueryResult<Result>> {
        assert.equal(this, client);
        return Promise.resolve({ rowCount: 0, rows: [] });
      },
      batchQuery: () => Promise.resolve([]),
      command: () => Promise.resolve({ rowCount: 0, rows: [] }),
      batchCommand: () => Promise.resolve([]),
    };
    const connection = sqlite3Connection({
      client,
      serializer: JSONSerializer,
    });
    try {
      assert.equal(await connection.open(), client);
      await connection.execute.query(SQL`SELECT 1`);
    } finally {
      await connection.close();
    }
  });
});
