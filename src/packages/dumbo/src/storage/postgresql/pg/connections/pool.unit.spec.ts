import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'vitest';
import type pg from 'pg';
import { SQL } from '../../../../core';
import { endAllPgPools, endPgPool, getPgPool, pgPool } from './pool';

describe('PostgreSQL pool cleanup compatibility', () => {
  const connectionString = 'postgresql://localhost/pool_cleanup';
  afterEach(endAllPgPools);

  it('closes a pool configured with native timeouts through the existing cleanup call', async () => {
    const pool = getPgPool({ connectionString, statement_timeout: 1000 });
    await endPgPool({ connectionString });
    assert.equal(pool.ending, true);
  });

  it('keeps the existing cache identity for native pool configuration', () => {
    const first = getPgPool({ connectionString, statement_timeout: 1000 });
    const second = getPgPool({ connectionString });
    assert.equal(first, second);
  });
});

describe('PostgreSQL connection cleanup failures', () => {
  for (const operation of ['query', 'connection', 'transaction'] as const) {
    it(`preserves the original ${operation} error and discards a client when restoring defaults fails`, async () => {
      const released: unknown[] = [];
      const client = {
        getTransactionStatus: () => 'I',
        query: (sql: string) => {
          if (sql.startsWith('SELECT current_setting'))
            return Promise.resolve({
              rowCount: 1,
              rows: [{ lock_timeout: '0' }],
            });
          if (sql.startsWith('SELECT set_config'))
            return Promise.reject(new Error('restore failed'));
          if (sql === 'SELECT 1 / 0')
            return Promise.reject(new Error('original query failed'));
          return Promise.resolve({ rowCount: 0, rows: [] });
        },
        release: (error?: unknown) => released.push(error),
      };
      const pool = pgPool({
        pool: {
          connect: () => Promise.resolve(client),
          options: { max: 1 },
        } as unknown as pg.Pool,
        timeouts: { lockMS: 50 },
      });
      const query = () => pool.execute.query(SQL`SELECT 1 / 0`);
      const result =
        operation === 'query'
          ? query()
          : operation === 'connection'
            ? pool.withConnection((connection) =>
                connection.execute.query(SQL`SELECT 1 / 0`),
              )
            : pool.withTransaction((transaction) =>
                transaction.execute.query(SQL`SELECT 1 / 0`),
              );
      await assert.rejects(result, { message: 'original query failed' });
      assert.equal(released.length, 1);
      assert.ok(released[0]);
    });
  }

  it('returns the result of a successful operation and discards the client when restoring defaults fails', async () => {
    const released: unknown[] = [];
    const client = {
      getTransactionStatus: () => 'I',
      query: (sql: string) => {
        if (sql.startsWith('SELECT current_setting'))
          return Promise.resolve({
            rowCount: 1,
            rows: [{ lock_timeout: '0' }],
          });
        if (sql.startsWith('SELECT set_config'))
          return Promise.reject(new Error('restore failed'));
        return Promise.resolve({ rowCount: 1, rows: [{ value: 1 }] });
      },
      release: (error?: unknown) => released.push(error),
    };
    const pool = pgPool({
      pool: {
        connect: () => Promise.resolve(client),
        options: { max: 1 },
      } as unknown as pg.Pool,
      timeouts: { lockMS: 50 },
    });
    const result = await pool.execute.query(SQL`SELECT 1`);
    assert.deepEqual(result.rows, [{ value: 1 }]);
    assert.equal(released.length, 1);
    assert.ok(released[0]);
  });
});

describe('PostgreSQL scoped timeout cleanup', () => {
  it('reuses a recovered client when the aborted transaction status arrives after the query error', async () => {
    const released: unknown[] = [];
    let status: 'I' | 'T' = 'I';
    const client = {
      getTransactionStatus: () => status,
      query: (sql: string) => {
        if (sql === 'BEGIN') status = 'T';
        if (sql === 'ROLLBACK') status = 'I';
        if (sql.startsWith('SELECT current_setting'))
          return Promise.resolve({
            rowCount: 1,
            rows: [{ lock_timeout: '3s' }],
          });
        if (sql === 'SELECT 1 / 0')
          return Promise.reject(
            Object.assign(new Error('original query failed'), {
              code: '22012',
            }),
          );
        if (sql.startsWith('SELECT set_config'))
          return Promise.reject(
            Object.assign(new Error('current transaction is aborted'), {
              code: '25P02',
            }),
          );
        return Promise.resolve({ rowCount: 0, rows: [] });
      },
      release: (error?: unknown) => released.push(error),
    };
    const pool = pgPool({
      pool: {
        connect: () => Promise.resolve(client),
        options: { max: 1 },
      } as unknown as pg.Pool,
    });
    await assert.rejects(
      pool.withTransaction(({ execute }) =>
        execute.query(SQL`SELECT 1 / 0`, { timeouts: { lockMS: 50 } }),
      ),
      { message: 'original query failed' },
    );
    assert.equal(status, 'I');
    assert.deepEqual(released, [undefined]);
  });

  for (const scope of ['query', 'connection'] as const) {
    for (const queryFails of [false, true]) {
      it(`discards a leased client after restoring a ${scope} override fails ${queryFails ? 'after a query failure' : 'after a successful query'}`, async () => {
        const released: unknown[] = [];
        const client = {
          getTransactionStatus: () => 'I',
          query: (sql: string) => {
            if (sql.startsWith('SELECT current_setting'))
              return Promise.resolve({
                rowCount: 1,
                rows: [{ lock_timeout: '0' }],
              });
            if (sql.startsWith('SELECT set_config'))
              return Promise.reject(new Error('restore failed'));
            if (queryFails && sql === 'SELECT 1 / 0')
              return Promise.reject(new Error('original query failed'));
            return Promise.resolve({ rowCount: 1, rows: [{ value: 1 }] });
          },
          release: (error?: unknown) => released.push(error),
        };
        const pool = pgPool({
          pool: {
            connect: () => Promise.resolve(client),
            options: { max: 1 },
          } as unknown as pg.Pool,
        });
        const options = { timeouts: { lockMS: 50 } };
        const sql = queryFails ? SQL`SELECT 1 / 0` : SQL`SELECT 1`;
        const result =
          scope === 'query'
            ? pool.execute.query(sql, options)
            : pool.withConnection(
                (connection) => connection.execute.query(sql),
                options,
              );
        if (queryFails)
          await assert.rejects(result, { message: 'original query failed' });
        else assert.deepEqual((await result).rows, [{ value: 1 }]);
        assert.equal(released.length, 1);
        assert.ok(released[0]);
      });
    }
  }
});
