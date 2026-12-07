import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { JSONSerializer } from '../../../../core';
import { SQLite3DriverType, type SQLite3Connection } from '../../sqlite3';
import type { QueryResult, QueryResultRow } from '../../../../core';
import type { SQLiteClient } from '../connections';
import { sqliteFormatter } from '../sql/formatter';
import { sqliteTransaction } from './index';

describe('SQLite transaction timeout restoration', () => {
  it.each([
    ['begin', 'BEGIN IMMEDIATE TRANSACTION'],
    ['commit', 'COMMIT'],
    ['rollback', 'ROLLBACK'],
  ] as const)(
    'preserves a failed %s when timeout restoration fails too',
    async (phase, statement) => {
      const original = new Error(`${phase} failed`);
      const client: SQLiteClient = {
        connect: () => Promise.resolve(),
        close: () => Promise.resolve(),
        query: <Result extends QueryResultRow>() =>
          Promise.resolve({
            rowCount: 1,
            rows: [{ timeout: 1000 }],
          } as unknown as QueryResult<Result>),
        batchQuery: () => Promise.resolve([]),
        batchCommand: () => Promise.resolve([]),
        command: (sql) =>
          sqliteFormatter.format(sql, { serializer: JSONSerializer }).query ===
          statement
            ? Promise.reject(original)
            : sqliteFormatter.format(sql, { serializer: JSONSerializer })
                  .query === 'PRAGMA busy_timeout = 1000'
              ? Promise.reject(new Error('restore failed'))
              : Promise.resolve({ rowCount: 0, rows: [] }),
      };
      const transaction = sqliteTransaction<SQLite3Connection>(
        SQLite3DriverType,
        () => ({}) as SQLite3Connection,
        JSONSerializer,
      )({
        client: Promise.resolve(client),
        options: { timeouts: { busyMS: 5 } },
        onTransactionFinished() {},
      });
      if (phase !== 'begin') await transaction.begin();
      await assert.rejects(transaction[phase](), (error) => error === original);
    },
  );
});
