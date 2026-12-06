import assert from 'assert';
import { describe, it } from 'vitest';
import {
  BatchCommandNoChangesError,
  InvalidOperationError,
  JSONSerializer,
  LockNotAvailableError,
  QueryCanceledError,
  SQL,
  sqlExecutor,
} from '../../../../core';
import type { PgClientOrPoolClient } from '../connections';
import { pgSQLExecutor } from './execute';

type RecordedCall = { text: string; params?: unknown[] };

const respondAsPostgres = (text: string) => {
  if (text.startsWith("SELECT current_setting('statement_timeout')"))
    return {
      rowCount: 1,
      rows: [{ statement_timeout: '5s', lock_timeout: '2s' }],
    };
  if (text.startsWith("SELECT current_setting('lock_timeout')"))
    return { rowCount: 1, rows: [{ lock_timeout: '2s' }] };
  return { rowCount: 0, rows: [] };
};

const fakePgClient = (
  respond: (text: string) => unknown = respondAsPostgres,
  getTransactionStatus: PgClientOrPoolClient['getTransactionStatus'] = () =>
    'I',
) => {
  const calls: RecordedCall[] = [];

  const client = {
    getTransactionStatus,
    query: (text: string, params?: unknown[]) => {
      calls.push(params ? { text, params } : { text });
      return new Promise((resolve) => resolve(respond(text)));
    },
  };

  return { client: client as unknown as PgClientOrPoolClient, calls };
};

const executorFor = (client: PgClientOrPoolClient) =>
  sqlExecutor(pgSQLExecutor({ serializer: JSONSerializer }), {
    connect: () => Promise.resolve(client),
  });

describe('pg SQL executor', () => {
  describe('with lockTimeoutMS', () => {
    const setLockTimeout = {
      text: "SELECT current_setting('lock_timeout') AS lock_timeout, set_config('lock_timeout', '50', false)",
    };
    const restoreLockTimeout = {
      text: "SELECT set_config('lock_timeout', '2s', false)",
    };

    it('restores the previous lock timeout after a batch succeeds', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).batchCommand([SQL`SELECT 1`, SQL`SELECT 2`], {
        lockTimeoutMS: 50,
      });

      assert.deepStrictEqual(calls, [
        setLockTimeout,
        { text: 'SELECT 1' },
        { text: 'SELECT 2' },
        restoreLockTimeout,
      ]);
    });

    it('reports lock contention and attempts to restore the previous lock timeout', async () => {
      const { client, calls } = fakePgClient((text) => {
        if (text === 'SELECT 1')
          throw Object.assign(
            new Error('canceling statement due to lock timeout'),
            {
              code: '55P03',
            },
          );
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () => executorFor(client).query(SQL`SELECT 1`, { lockTimeoutMS: 50 }),
        LockNotAvailableError,
      );

      assert.deepStrictEqual(calls, [
        setLockTimeout,
        { text: 'SELECT 1' },
        restoreLockTimeout,
      ]);
    });

    it('keeps the lock error when restoring the timeout fails in an aborted transaction', async () => {
      const { client } = fakePgClient((text) => {
        if (text === 'SELECT 1')
          throw Object.assign(
            new Error('canceling statement due to lock timeout'),
            {
              code: '55P03',
            },
          );
        if (text.startsWith('SELECT set_config'))
          throw Object.assign(new Error('transaction is aborted'), {
            code: '25P02',
          });
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () => executorFor(client).query(SQL`SELECT 1`, { lockTimeoutMS: 50 }),
        LockNotAvailableError,
      );
    });

    it('sets both timeouts in one call and restores both in one call', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).query(SQL`SELECT 1`, {
        timeoutMS: 1000,
        lockTimeoutMS: 50,
      });

      assert.deepStrictEqual(calls, [
        {
          text: "SELECT current_setting('statement_timeout') AS statement_timeout, set_config('statement_timeout', '1000', false), current_setting('lock_timeout') AS lock_timeout, set_config('lock_timeout', '50', false)",
        },
        { text: 'SELECT 1' },
        {
          text: "SELECT set_config('statement_timeout', '5s', false), set_config('lock_timeout', '2s', false)",
        },
      ]);
    });

    it('validates both timeout values before sending anything', async () => {
      const { client, calls } = fakePgClient();

      await assert.rejects(
        () =>
          executorFor(client).query(SQL`SELECT 1`, {
            timeoutMS: 1000,
            lockTimeoutMS: -1,
          }),
        InvalidOperationError,
      );

      assert.deepStrictEqual(calls, []);
    });

    it('restores both timeouts in one call when the statement fails', async () => {
      const { client, calls } = fakePgClient((text) => {
        if (text === 'SELECT 1')
          throw Object.assign(new Error('canceling statement'), {
            code: '57014',
          });
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () =>
          executorFor(client).query(SQL`SELECT 1`, {
            timeoutMS: 1000,
            lockTimeoutMS: 50,
          }),
        QueryCanceledError,
      );

      assert.equal(calls.length, 3);
      assert.deepStrictEqual(calls[2], {
        text: "SELECT set_config('statement_timeout', '5s', false), set_config('lock_timeout', '2s', false)",
      });
    });

    it('restores using the same scope as setup when the statement starts a transaction', async () => {
      let transactionStarted = false;
      const { client, calls } = fakePgClient(
        (text) => {
          if (text === 'BEGIN') transactionStarted = true;
          return respondAsPostgres(text);
        },
        () => (transactionStarted ? 'T' : 'I'),
      );

      await executorFor(client).command(SQL`BEGIN`, {
        timeoutMS: 1000,
        lockTimeoutMS: 50,
      });

      assert.deepStrictEqual(calls[2], {
        text: "SELECT set_config('statement_timeout', '5s', false), set_config('lock_timeout', '2s', false)",
      });
    });

    it('does not execute the batch when setting both timeouts fails', async () => {
      const { client, calls } = fakePgClient((text) => {
        if (text.startsWith("SELECT current_setting('statement_timeout')"))
          throw Object.assign(new Error('canceling statement'), {
            code: '57014',
          });
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () =>
          executorFor(client).query(SQL`SELECT 1`, {
            timeoutMS: 1000,
            lockTimeoutMS: 50,
          }),
        QueryCanceledError,
      );

      assert.deepStrictEqual(calls, [
        {
          text: "SELECT current_setting('statement_timeout') AS statement_timeout, set_config('statement_timeout', '1000', false), current_setting('lock_timeout') AS lock_timeout, set_config('lock_timeout', '50', false)",
        },
      ]);
    });

    it.each([-1, 1.5, NaN, Infinity, 2147483648])(
      'rejects lockTimeoutMS %s before running the statement',
      async (lockTimeoutMS) => {
        const { client, calls } = fakePgClient();

        await assert.rejects(
          () => executorFor(client).query(SQL`SELECT 1`, { lockTimeoutMS }),
          InvalidOperationError,
        );

        assert.deepStrictEqual(calls, []);
      },
    );
  });

  describe('without timeoutMS', () => {
    it('query sends only its statement', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).query(SQL`SELECT 1`);

      assert.deepStrictEqual(calls, [{ text: 'SELECT 1' }]);
    });

    it('batchQuery sends only its statements', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).batchQuery([SQL`SELECT 1`, SQL`SELECT 2`]);

      assert.deepStrictEqual(calls, [
        { text: 'SELECT 1' },
        { text: 'SELECT 2' },
      ]);
    });

    it('command sends only its statement', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).command(SQL`DELETE FROM users`);

      assert.deepStrictEqual(calls, [{ text: 'DELETE FROM users' }]);
    });

    it('batchCommand sends only its statements', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).batchCommand([
        SQL`DELETE FROM users`,
        SQL`DELETE FROM roles`,
      ]);

      assert.deepStrictEqual(calls, [
        { text: 'DELETE FROM users' },
        { text: 'DELETE FROM roles' },
      ]);
    });
  });

  describe('with multiple statements in one SQL', () => {
    const respondWithResultPerStatement = () => [
      { rowCount: null, rows: [] },
      { rowCount: 1, rows: [{ value: 1 }] },
    ];

    it('query returns the rows of the last statement', async () => {
      const { client } = fakePgClient(respondWithResultPerStatement);

      const result = await executorFor(client).query(
        SQL`BEGIN; SELECT 1 AS value`,
      );

      assert.deepStrictEqual(result, { rowCount: 1, rows: [{ value: 1 }] });
    });

    it('command returns the rows of the last statement', async () => {
      const { client } = fakePgClient(respondWithResultPerStatement);

      const result = await executorFor(client).command(
        SQL`BEGIN; SELECT 1 AS value`,
      );

      assert.deepStrictEqual(result, { rowCount: 1, rows: [{ value: 1 }] });
    });

    it('batchCommand with assertChanges fails when the last statement changes no rows', async () => {
      const { client } = fakePgClient(() => [
        { rowCount: 1, rows: [] },
        { rowCount: 0, rows: [] },
      ]);

      await assert.rejects(
        () =>
          executorFor(client).batchCommand(
            [SQL`DELETE FROM users; DELETE FROM roles`],
            { assertChanges: true },
          ),
        BatchCommandNoChangesError,
      );
    });

    it('batchCommand with assertChanges succeeds when the last statement changes rows', async () => {
      const { client } = fakePgClient(() => [
        { rowCount: 0, rows: [] },
        { rowCount: 1, rows: [] },
      ]);

      const [result] = await executorFor(client).batchCommand(
        [SQL`DELETE FROM users; DELETE FROM roles`],
        { assertChanges: true },
      );

      assert.strictEqual(result!.rowCount, 1);
    });
  });

  describe('with timeoutMS', () => {
    const setStatementTimeout = {
      text: "SELECT current_setting('statement_timeout') AS statement_timeout, set_config('statement_timeout', '50', false)",
    };
    const restoreStatementTimeout = {
      text: "SELECT set_config('statement_timeout', '5s', false)",
    };

    it('query sets the timeout, runs its statement, then restores the previous timeout', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).query(SQL`SELECT 1`, { timeoutMS: 50 });

      assert.deepStrictEqual(calls, [
        setStatementTimeout,
        { text: 'SELECT 1' },
        restoreStatementTimeout,
      ]);
    });

    it('batchQuery sets the timeout, runs its statements, then restores the previous timeout', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).batchQuery([SQL`SELECT 1`, SQL`SELECT 2`], {
        timeoutMS: 50,
      });

      assert.deepStrictEqual(calls, [
        setStatementTimeout,
        { text: 'SELECT 1' },
        { text: 'SELECT 2' },
        restoreStatementTimeout,
      ]);
    });

    it('command sets the timeout, runs its statement, then restores the previous timeout', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).command(SQL`DELETE FROM users`, {
        timeoutMS: 50,
      });

      assert.deepStrictEqual(calls, [
        setStatementTimeout,
        { text: 'DELETE FROM users' },
        restoreStatementTimeout,
      ]);
    });

    it('batchCommand sets the timeout, runs its statements, then restores the previous timeout', async () => {
      const { client, calls } = fakePgClient();

      await executorFor(client).batchCommand(
        [SQL`DELETE FROM users`, SQL`DELETE FROM roles`],
        { timeoutMS: 50 },
      );

      assert.deepStrictEqual(calls, [
        setStatementTimeout,
        { text: 'DELETE FROM users' },
        { text: 'DELETE FROM roles' },
        restoreStatementTimeout,
      ]);
    });

    it('restores the previous timeout when a statement fails', async () => {
      const { client, calls } = fakePgClient((text) => {
        if (text === 'SELECT 1')
          throw Object.assign(new Error('canceling statement'), {
            code: '57014',
          });
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () => executorFor(client).query(SQL`SELECT 1`, { timeoutMS: 50 }),
        QueryCanceledError,
      );

      assert.deepStrictEqual(calls, [
        setStatementTimeout,
        { text: 'SELECT 1' },
        restoreStatementTimeout,
      ]);
    });

    it.each([-1, 1.5])(
      'rejects timeoutMS %s without sending anything',
      async (timeoutMS) => {
        const { client, calls } = fakePgClient();

        await assert.rejects(
          () => executorFor(client).query(SQL`SELECT 1`, { timeoutMS }),
          InvalidOperationError,
        );

        assert.deepStrictEqual(calls, []);
      },
    );

    it('throws the mapped error and sends nothing else when setting the timeout fails', async () => {
      const { client, calls } = fakePgClient((text) => {
        if (text.startsWith("SELECT current_setting('statement_timeout')"))
          throw Object.assign(new Error('canceling statement'), {
            code: '57014',
          });
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () => executorFor(client).query(SQL`SELECT 1`, { timeoutMS: 50 }),
        QueryCanceledError,
      );

      assert.deepStrictEqual(calls, [setStatementTimeout]);
    });

    it('throws the failed statement error when restoring the previous timeout fails too', async () => {
      const { client } = fakePgClient((text) => {
        if (text === 'DELETE FROM users')
          throw Object.assign(new Error('canceling statement'), {
            code: '57014',
          });
        if (text.startsWith('SELECT set_config'))
          throw Object.assign(new Error('transaction is aborted'), {
            code: '25P02',
          });
        return respondAsPostgres(text);
      });

      await assert.rejects(
        () =>
          executorFor(client).command(SQL`DELETE FROM users`, {
            timeoutMS: 50,
          }),
        QueryCanceledError,
      );
    });
  });
});
