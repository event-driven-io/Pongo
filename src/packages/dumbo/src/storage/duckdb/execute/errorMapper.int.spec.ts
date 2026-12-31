import assert from 'node:assert';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  CheckViolationError,
  DataError,
  ForeignKeyViolationError,
  InvalidOperationError,
  NotNullViolationError,
  SQL,
  UniqueConstraintError,
} from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';

describe('DuckDB error mapping', () => {
  let pool: DuckDBPool;

  beforeEach(async () => {
    pool = duckdbPool({ fileName: ':memory:' });
    await pool.execute.batchCommand([
      SQL`CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR UNIQUE, age INTEGER NOT NULL CHECK (age < 100))`,
      SQL`CREATE TABLE orders (user_id INTEGER REFERENCES users (id))`,
      SQL`INSERT INTO users VALUES (1, 'a@b.c', 20)`,
      SQL`INSERT INTO orders VALUES (1)`,
    ]);
  });

  afterEach(() => pool.close());

  it.each([
    {
      failure: 'a duplicated primary key',
      sql: SQL`INSERT INTO users VALUES (1, 'd@e.f', 20)`,
      errorType: UniqueConstraintError.ErrorType,
    },
    {
      failure: 'a duplicated unique value',
      sql: SQL`INSERT INTO users VALUES (2, 'a@b.c', 20)`,
      errorType: UniqueConstraintError.ErrorType,
    },
    {
      failure: 'a missing referenced row',
      sql: SQL`INSERT INTO orders VALUES (9)`,
      errorType: ForeignKeyViolationError.ErrorType,
    },
    {
      failure: 'deleting a referenced row',
      sql: SQL`DELETE FROM users WHERE id = 1`,
      errorType: ForeignKeyViolationError.ErrorType,
    },
    {
      failure: 'a missing required value',
      sql: SQL`INSERT INTO users VALUES (2, 'd@e.f', NULL)`,
      errorType: NotNullViolationError.ErrorType,
    },
    {
      failure: 'a value refused by a check',
      sql: SQL`INSERT INTO users VALUES (2, 'd@e.f', 100)`,
      errorType: CheckViolationError.ErrorType,
    },
    {
      failure: 'a value of a wrong type',
      sql: SQL`SELECT 'x'::INTEGER`,
      errorType: DataError.ErrorType,
    },
    {
      failure: 'a number out of range',
      sql: SQL`SELECT 9223372036854775807 + 1`,
      errorType: DataError.ErrorType,
    },
    {
      failure: 'a syntax error',
      sql: SQL`SELEC 1`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'a missing table',
      sql: SQL`SELECT * FROM missing`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'a missing column',
      sql: SQL`SELECT missing FROM users`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'a missing data file',
      sql: SQL`SELECT * FROM '/missing/data.parquet'`,
      errorType: InvalidOperationError.ErrorType,
    },
  ])('reports $failure as $errorType', async ({ sql, errorType }) => {
    await assert.rejects(pool.execute.command(sql), { errorType });
  });

  it('reports a database file that cannot be opened as InvalidOperationError', async () => {
    const missing = duckdbPool({
      fileName: path.join('/missing', 'app.duckdb'),
    });

    try {
      await assert.rejects(missing.execute.query(SQL`SELECT 1`), {
        errorType: InvalidOperationError.ErrorType,
      });
    } finally {
      await missing.close();
    }
  });
});
