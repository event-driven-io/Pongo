import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  CheckViolationError,
  DataError,
  ForeignKeyViolationError,
  InsufficientResourcesError,
  IntegrityConstraintViolationError,
  InvalidOperationError,
  LockNotAvailableError,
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
    {
      failure: 'a condition refused by MERGE',
      sql: SQL`MERGE INTO users USING (SELECT 1 AS id) AS new USING (id) WHEN MATCHED THEN ERROR 'refused'`,
      errorType: IntegrityConstraintViolationError.ErrorType,
    },
    {
      failure: 'a wrong JSON',
      sql: SQL`SELECT '{'::JSON`,
      errorType: DataError.ErrorType,
    },
    {
      failure: 'a wrong date',
      sql: SQL`SELECT '2024-13-01'::DATE`,
      errorType: DataError.ErrorType,
    },
    {
      failure: 'a decimal that is too large',
      sql: SQL`SELECT 99.99::DECIMAL(3, 1)`,
      errorType: DataError.ErrorType,
    },
    {
      failure: 'a raised error',
      sql: SQL`SELECT error('refused')`,
      errorType: DataError.ErrorType,
    },
    {
      failure: 'an unknown function',
      sql: SQL`SELECT missing(1)`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'an unknown type',
      sql: SQL`SELECT 1::missing`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'an unknown setting',
      sql: SQL`SET missing = 1`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'a change DuckDB does not support',
      sql: SQL`ALTER TABLE users ADD CONSTRAINT adult CHECK (age > 17)`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'dropping a referenced table',
      sql: SQL`DROP TABLE users`,
      errorType: InvalidOperationError.ErrorType,
    },
    {
      failure: 'a commit without a transaction',
      sql: SQL`COMMIT`,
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

  it('reports the same key added by two transactions as UniqueConstraintError', async () => {
    const first = pool.transaction();
    const second = pool.transaction();
    await first.begin();
    await second.begin();
    await first.execute.command(
      SQL`INSERT INTO users VALUES (2, 'first@b.c', 20)`,
    );
    await second.execute.command(
      SQL`INSERT INTO users VALUES (2, 'second@b.c', 20)`,
    );
    await first.commit();

    await assert.rejects(second.commit(), {
      errorType: UniqueConstraintError.ErrorType,
    });
  });

  it('reports a query over the memory limit as InsufficientResourcesError', async () => {
    const limited = duckdbPool({
      fileName: ':memory:',
      instanceOptions: { memory_limit: '10MB', max_temp_directory_size: '0KB' },
    });

    try {
      await assert.rejects(
        limited.execute.command(
          SQL`CREATE TABLE large AS SELECT hash(range)::VARCHAR AS value FROM range(5000000)`,
        ),
        { errorType: InsufficientResourcesError.ErrorType },
      );
    } finally {
      await limited.close();
    }
  });

  it.skipIf(!fs.existsSync('/dev/full'))(
    'reports a full disk as InsufficientResourcesError',
    () =>
      assert.rejects(
        pool.execute.command(
          SQL`COPY (SELECT range FROM range(100000)) TO '/dev/full' (FORMAT csv)`,
        ),
        { errorType: InsufficientResourcesError.ErrorType },
      ),
  );

  describe('with files', () => {
    let directory: string;

    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
    });

    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

    it('reports a file that is not a database as InvalidOperationError', async () => {
      const fileName = path.join(directory, 'text.duckdb');
      fs.writeFileSync(fileName, 'text'.repeat(5000));
      const text = duckdbPool({ fileName });

      try {
        await assert.rejects(text.execute.query(SQL`SELECT 1`), {
          errorType: InvalidOperationError.ErrorType,
        });
      } finally {
        await text.close();
      }
    });

    it('reports a database attached twice as LockNotAvailableError', async () => {
      const attach = (name: string) =>
        pool.execute.command(
          SQL`ATTACH ${SQL.literal(path.join(directory, 'app.duckdb'))} AS ${SQL.identifier(name)}`,
        );
      await attach('first_name');

      await assert.rejects(attach('second_name'), {
        errorType: LockNotAvailableError.ErrorType,
      });
    });

    it('reports a write to a read-only database as InvalidOperationError', async () => {
      const fileName = path.join(directory, 'app.duckdb');
      const writer = duckdbPool({ fileName });
      await writer.execute.command(SQL`CREATE TABLE users (id INTEGER)`);
      await writer.close();
      const reader = duckdbPool({ fileName, readonly: true });

      try {
        await assert.rejects(
          reader.execute.command(SQL`INSERT INTO users VALUES (1)`),
          { errorType: InvalidOperationError.ErrorType },
        );
      } finally {
        await reader.close();
      }
    });
  });
});
