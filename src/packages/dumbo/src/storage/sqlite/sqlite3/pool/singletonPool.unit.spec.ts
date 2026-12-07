import assert from 'node:assert';
import { describe, it } from 'vitest';
import {
  JSONSerializer,
  SQL,
  type QueryResult,
  type QueryResultRow,
} from '../../../../core';
import {
  sqlite3Connection,
  SQLite3DriverType,
  type SQLite3Connection,
} from '../connections';
import { sqliteSingletonPool } from '../../core/pool/singletonPool';

const queryResult = <
  Result extends QueryResultRow = QueryResultRow,
>(): QueryResult<Result> => ({ rowCount: 0, rows: [] });

const fakeConnection = (
  command: SQLite3Connection['execute']['command'],
): SQLite3Connection =>
  sqlite3Connection({
    serializer: JSONSerializer,
    client: {
      connect: () => Promise.resolve(),
      close: () => Promise.resolve(),
      batchCommand: () => Promise.resolve([]),
      batchQuery: () => Promise.resolve([]),
      command,
      query: () => Promise.resolve(queryResult()),
    },
  });

const withDeadline = async <Result>(
  work: Promise<Result>,
  ms = 500,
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

describe('sqliteSingletonPool', () => {
  it('finishes an active readonly callback before starting another caller on the same connection', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const events: string[] = [];
    const pool = sqliteSingletonPool({
      driverType: SQLite3DriverType,
      getConnection: () => fakeConnection(() => Promise.resolve(queryResult())),
    });
    const read = pool.withConnection(
      async () => {
        events.push('read started');
        entered.resolve();
        await release.promise;
        events.push('read finished');
      },
      { readonly: true },
    );
    await entered.promise;
    const next = pool.withConnection(() => {
      events.push('next started');
      return Promise.resolve();
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(events, ['read started']);
      release.resolve();
      await Promise.all([read, next]);
      assert.deepEqual(events, [
        'read started',
        'read finished',
        'next started',
      ]);
    } finally {
      release.resolve();
      await Promise.allSettled([read, next]);
      await pool.close();
    }
  });

  it('does not start queued writer work when the caller aborts while waiting', async () => {
    const firstCommandStarted = Promise.withResolvers<void>();
    const firstCommandCanFinish = Promise.withResolvers<void>();
    let commandCallCount = 0;
    const command: SQLite3Connection['execute']['command'] = async <
      Result extends QueryResultRow = QueryResultRow,
    >() => {
      commandCallCount++;
      if (commandCallCount === 1) {
        firstCommandStarted.resolve();
        await firstCommandCanFinish.promise;
      }
      return queryResult<Result>();
    };
    const connection = fakeConnection(command);
    const pool = sqliteSingletonPool({
      driverType: SQLite3DriverType,
      getConnection: () => connection,
    });
    const abortController = new AbortController();

    const activeCommand = pool.execute.command(SQL`SELECT 1`);
    await firstCommandStarted.promise;

    const queuedCommand = pool.execute.command(SQL`SELECT 1`, {
      abort: { signal: abortController.signal },
    });
    abortController.abort(new Error('queued writer aborted'));

    await assert.rejects(queuedCommand, /queued writer aborted/);

    firstCommandCanFinish.resolve();
    await activeCommand;
    await pool.close();

    assert.strictEqual(commandCallCount, 1);
  });

  describe('reentrancy', () => {
    const poolOnFakeConnection = () =>
      sqliteSingletonPool({
        driverType: SQLite3DriverType,
        getConnection: () =>
          fakeConnection(() => Promise.resolve(queryResult())),
      });

    it('lets a readonly callback query and start a transaction through the pool', async () => {
      const pool = poolOnFakeConnection();
      try {
        const result = await withDeadline(
          pool.withConnection(
            async () => {
              const query = await pool.execute.query(SQL`SELECT 1`);
              const transaction = await pool.withTransaction(() =>
                pool.execute.query(SQL`SELECT 1`),
              );
              return [query, transaction];
            },
            { readonly: true },
          ),
        );
        assert.deepStrictEqual(result, [queryResult(), queryResult()]);
      } finally {
        await pool.close();
      }
    });

    it('lets withConnection nest inside withConnection', async () => {
      const pool = poolOnFakeConnection();

      try {
        const result = await withDeadline(
          pool.withConnection(() =>
            pool.withConnection(() => Promise.resolve('inner ran')),
          ),
        );

        assert.strictEqual(result, 'inner ran');
      } finally {
        await pool.close();
      }
    });

    it('lets withConnection nest inside withTransaction', async () => {
      const pool = poolOnFakeConnection();

      try {
        const result = await withDeadline(
          pool.withTransaction(() =>
            pool
              .withConnection(() => Promise.resolve('inner ran'))
              .then((value) => ({
                success: true as const,
                result: value,
              })),
          ),
        );

        assert.strictEqual(result, 'inner ran');
      } finally {
        await pool.close();
      }
    });

    it('lets withTransaction nest inside withConnection', async () => {
      const pool = poolOnFakeConnection();

      try {
        const result = await withDeadline(
          pool.withConnection(() =>
            pool.withTransaction(() =>
              Promise.resolve({ success: true as const, result: 'inner ran' }),
            ),
          ),
        );

        assert.strictEqual(result, 'inner ran');
      } finally {
        await pool.close();
      }
    });
  });
});
