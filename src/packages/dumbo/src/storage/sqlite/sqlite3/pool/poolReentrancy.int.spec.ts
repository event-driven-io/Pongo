import assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { SQL } from '../../../../core';
import { sqlite3Pool, type Sqlite3Pool } from '../../sqlite3';

const withDeadline = { timeout: 30000 };

const beforeDeadline = async <Result>(
  work: Promise<Result>,
  ms = 1000,
): Promise<Result | 'timed out'> => {
  let timeoutId: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      work,
      new Promise<'timed out'>((resolve) => {
        timeoutId = setTimeout(() => resolve('timed out'), ms);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};

describe('SQLite pool reentrancy', () => {
  const fileName = 'reentrancy-test.db';

  const cleanupDb = (file: string) => {
    try {
      fs.unlinkSync(file);
      fs.unlinkSync(`${file}-shm`);
      fs.unlinkSync(`${file}-wal`);
    } catch {
      // ignore
    }
  };

  beforeAll(() => cleanupDb(fileName));
  afterAll(() => cleanupDb(fileName));

  const poolShapes: [string, () => Sqlite3Pool][] = [
    ['singleton pool (in-memory)', () => sqlite3Pool({ fileName: ':memory:' })],
    ['dual pool (file-backed)', () => sqlite3Pool({ fileName })],
  ];

  for (const [shape, createPool] of poolShapes) {
    describe(shape, () => {
      it(
        'preserves the waiting transaction caller context before and after a nested query',
        withDeadline,
        async () => {
          // Given
          const pool = createPool();
          const callerContext = new AsyncLocalStorage<string>();
          const writerAcquired = Promise.withResolvers<void>();
          const releaseWriter = Promise.withResolvers<void>();
          const holdingTransaction = pool.withTransaction(async () => {
            writerAcquired.resolve();
            await releaseWriter.promise;
          });

          try {
            await writerAcquired.promise;

            // When
            const waitingTransaction = callerContext.run('queued caller', () =>
              pool.withTransaction(async () => {
                const contextBeforeQuery = callerContext.getStore();
                const query = await pool.withConnection((connection) =>
                  connection.execute.query<{ one: number }>(
                    SQL`SELECT 1 AS one`,
                  ),
                );
                return {
                  success: true,
                  result: {
                    contextBeforeQuery,
                    contextAfterQuery: callerContext.getStore(),
                    rows: query.rows,
                  },
                };
              }),
            );

            releaseWriter.resolve();
            const observedContext = await waitingTransaction;

            // Then
            assert.deepStrictEqual(observedContext, {
              contextBeforeQuery: 'queued caller',
              contextAfterQuery: 'queued caller',
              rows: [{ one: 1 }],
            });
          } finally {
            releaseWriter.resolve();
            await holdingTransaction;
            await pool.close();
            callerContext.disable();
          }
        },
      );

      it(
        'runs a query on a connection acquired inside another connection',
        withDeadline,
        async () => {
          const pool = createPool();

          try {
            const result = await beforeDeadline(
              pool.withConnection(() =>
                pool.withConnection((connection) =>
                  connection.execute.query(SQL`SELECT 1 AS one`),
                ),
              ),
            );

            assert.notStrictEqual(result, 'timed out');
          } finally {
            await pool.close();
          }
        },
      );

      it(
        'runs a transaction opened inside a connection',
        withDeadline,
        async () => {
          const pool = createPool();

          try {
            const result = await beforeDeadline(
              pool.withConnection(() =>
                pool.withTransaction(() =>
                  Promise.resolve({ success: true as const, result: 'done' }),
                ),
              ),
            );

            assert.strictEqual(result, 'done');
          } finally {
            await pool.close();
          }
        },
      );

      it(
        'runs a query on a connection acquired inside a transaction',
        withDeadline,
        async () => {
          const pool = createPool();

          try {
            const result = await beforeDeadline(
              pool.withTransaction(() =>
                pool
                  .withConnection((connection) =>
                    connection.execute.query(SQL`SELECT 1 AS one`),
                  )
                  .then((result) => ({ success: true as const, result })),
              ),
            );

            assert.notStrictEqual(result, 'timed out');
          } finally {
            await pool.close();
          }
        },
      );
    });
  }
});
