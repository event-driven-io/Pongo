import { DuckDBInstance } from '@duckdb/node-api';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { InvalidOperationError, JSONSerializer, SQL } from '../../../core';
import { duckdbConnection } from './connection';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

const timeouts = { statementMS: 50 };

describe('DuckDB timeout options', () => {
  let pool: DuckDBPool;

  beforeEach(() => {
    pool = duckdbPool({ fileName: ':memory:' });
  });

  afterEach(() => pool.close());

  it('rejects timeouts for a pool', async () => {
    const client = await (await DuckDBInstance.create(':memory:')).connect();
    const connection = duckdbConnection({ client, serializer: JSONSerializer });

    for (const options of [
      { fileName: ':memory:', timeouts },
      { client, timeouts },
      { connection, timeouts },
    ])
      assert.throws(
        // @ts-expect-error DuckDB has no timeouts
        () => duckdbPool(options),
        InvalidOperationError,
      );
    client.closeSync();
  });

  it('rejects timeouts for a connection scope, on a new and on a reused connection', async () => {
    const withTimeouts = () =>
      pool.withConnection(
        ({ execute }) => execute.query(SQL`SELECT 1`),
        // @ts-expect-error DuckDB has no timeouts
        { timeouts },
      );

    await assert.rejects(withTimeouts(), InvalidOperationError);
    await pool.execute.query(SQL`SELECT 1`);
    await assert.rejects(withTimeouts(), InvalidOperationError);
  });

  it('rejects timeouts for a transaction and runs none of it', async () => {
    let hasRun = false;
    await assert.rejects(
      pool.withTransaction(
        () => {
          hasRun = true;
          return Promise.resolve();
        },
        // @ts-expect-error DuckDB has no timeouts
        { timeouts },
      ),
      InvalidOperationError,
    );
    assert.equal(hasRun, false);
  });

  it('gives the connection back when a transaction refuses to begin', async () => {
    const single = duckdbPool({ fileName: ':memory:', maxConnections: 1 });
    try {
      // @ts-expect-error DuckDB has no timeouts
      const transaction = single.transaction({ timeouts });
      await assert.rejects(transaction.begin(), InvalidOperationError);

      const { rows } = await single.execute.query(SQL`SELECT 1 AS one`);
      assert.deepEqual(rows, [{ one: 1 }]);
      await transaction.rollback();
    } finally {
      await single.close({ force: true });
    }
  });

  it('rejects timeouts for a nested transaction', async () => {
    await assert.rejects(
      pool.withTransaction(
        (transaction) =>
          transaction.withTransaction(
            ({ execute }) => execute.query(SQL`SELECT 1`),
            // @ts-expect-error DuckDB has no timeouts
            { timeouts },
          ),
        { allowNestedTransactions: true },
      ),
      InvalidOperationError,
    );
  });

  it('rejects default transaction timeouts', async () => {
    const configured = duckdbPool({
      fileName: ':memory:',
      transactionOptions: {
        // @ts-expect-error DuckDB has no timeouts
        timeouts,
      },
    });
    try {
      await assert.rejects(
        configured.withTransaction(({ execute }) =>
          execute.query(SQL`SELECT 1`),
        ),
        InvalidOperationError,
      );
    } finally {
      await configured.close();
    }
  });
});
