import assert from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import {
  DumboError,
  InvalidOperationError,
  LockNotAvailableError,
  QueryCanceledError,
  SQL,
  tracer,
  type PoolCloseOptions,
} from '../../../core';
import { duckdbPool, type DuckDBPool } from './pool';

const withDeadline = { timeout: 30000 };

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const duckdbModulePath = createRequire(import.meta.url).resolve(
  '@duckdb/node-api',
);
const coreModuleURL = pathToFileURL(
  path.resolve(testDirectory, '../../../core/index.ts'),
).href;
const poolModuleURL = pathToFileURL(
  path.resolve(testDirectory, './pool.ts'),
).href;

type Child = {
  started: Promise<string>;
  release: () => Promise<number | null>;
};

const children: ChildProcess[] = [];

const startChild = (args: string[], startedLine: string): Child => {
  const child = spawn(process.execPath, args, {
    cwd: testDirectory,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);

  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (data) => (stderr += String(data)));

  const exited = new Promise<number | null>((resolve) =>
    child.on('exit', (code) => resolve(code)),
  );
  const started = new Promise<string>((resolve, reject) => {
    child.stdout.on('data', (data) => {
      stdout += String(data);
      const line = stdout.split('\n').find((l) => l.startsWith(startedLine));
      if (line) resolve(line);
    });
    void exited.then((code) =>
      reject(new Error(`Child exited with ${code}: ${stderr}`)),
    );
  });

  return {
    started,
    release: () => {
      child.stdin.end();
      return exited;
    },
  };
};

const startWriterProcess = (fileName: string): Child =>
  startChild(
    [
      '-e',
      `
      const { DuckDBInstance } = require(${JSON.stringify(duckdbModulePath)});
      (async () => {
        const instance = await DuckDBInstance.create(${JSON.stringify(fileName)});
        const connection = await instance.connect();
        process.stdout.write('ready\\n');
        process.stdin.on('end', () => {
          connection.closeSync();
          instance.closeSync();
          process.exit(0);
        });
        process.stdin.resume();
      })().catch((error) => {
        process.stderr.write(String(error));
        process.exit(1);
      });
      `,
    ],
    'ready',
  );

const startReadOnlyPoolProcess = (fileName: string): Child =>
  startChild(
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `
      const { SQL } = await import(${JSON.stringify(coreModuleURL)});
      const { duckdbPool } = await import(${JSON.stringify(poolModuleURL)});
      const pool = duckdbPool({ fileName: ${JSON.stringify(fileName)}, readonly: true });
      const { rows } = await pool.execute.query(SQL\`SELECT count(*) AS n FROM t\`);
      process.stdout.write('read ' + rows[0].n + '\\n');
      process.stdin.on('end', async () => {
        await pool.close();
        process.exit(0);
      });
      process.stdin.resume();
      `,
    ],
    'read',
  );

const createTableWithRow = async (fileName: string) => {
  const pool = duckdbPool({ fileName });
  try {
    await pool.execute.command(
      SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
    );
    await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
  } finally {
    await pool.close();
  }
};

const isLockNotAvailable = (error: unknown) =>
  DumboError.isInstanceOf(error, {
    errorType: LockNotAvailableError.ErrorType,
  });

const isReadOnlyRefusal = (error: unknown) =>
  DumboError.isInstanceOf(error) && /read-only mode/.test(error.message);

const recordSettlement = <Result>(
  order: string[],
  name: string,
  promise: Promise<Result>,
): Promise<Result> =>
  promise.then(
    (result) => {
      order.push(name);
      return result;
    },
    (error: unknown) => {
      order.push(`${name} failed`);
      throw error;
    },
  );

const LONG_QUERY = SQL`SELECT count(*) AS n FROM range(50000000)`;

const closeWaitsForRunningQuery = async (pool: DuckDBPool) => {
  await pool.execute.query(SQL`SELECT 1`);
  const order: string[] = [];

  const query = recordSettlement(
    order,
    'query',
    pool.execute.query(LONG_QUERY),
  );
  const closing = recordSettlement(order, 'close', pool.close());
  const [result] = await Promise.all([query, closing]);

  assert.deepStrictEqual(order, ['query', 'close']);
  assert.deepStrictEqual(result.rows, [{ n: 50000000n }]);
};

const heavyQuery = SQL`SELECT max(sin(a.range * b.range)) FROM range(20000) a, range(10000) b`;

const closeStopsRunningQuery = async (
  pool: DuckDBPool,
  options: PoolCloseOptions,
) => {
  await pool.execute.query(SQL`SELECT 1`);

  const query = assert.rejects(pool.execute.query(heavyQuery), (error) =>
    DumboError.isInstanceOf(error, {
      errorType: QueryCanceledError.ErrorType,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  await pool.close(options);
  await query;
};

const closeStopsEveryQueryOnConnection = async (pool: DuckDBPool) => {
  const errors: unknown[] = [];
  const work = pool
    .withConnection(async ({ execute }) => {
      const run = () =>
        execute.query(heavyQuery).catch((error: unknown) => {
          errors.push(error);
        });
      await Promise.all([run(), run(), run()]);
      await run();
    })
    .catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  await pool.close({ force: true });
  await work;

  assert.strictEqual(errors.length, 4);
};

const secondBeginKeepsTransaction = async (pool: DuckDBPool) => {
  await pool.execute.command(SQL`CREATE TABLE begun (id INTEGER)`);
  const transaction = pool.transaction();
  await transaction.begin();
  await transaction.execute.command(SQL`INSERT INTO begun VALUES (1)`);

  await Promise.all([
    assert.rejects(transaction.begin(), InvalidOperationError),
    assert.rejects(transaction.begin(), InvalidOperationError),
  ]);
  await transaction.commit();

  const { rows } = await pool.execute.query(SQL`SELECT id FROM begun`);
  assert.deepStrictEqual(rows, [{ id: 1 }]);
};

const nestedTransactionKeepsConnection = async (pool: DuckDBPool) => {
  await pool.execute.command(SQL`CREATE TABLE nested (id INTEGER)`);
  const transaction = pool.transaction({ allowNestedTransactions: true });
  await transaction.begin();
  await transaction.withTransaction(({ execute }) =>
    execute.command(SQL`INSERT INTO nested VALUES (1)`),
  );

  await pool.execute.command(SQL`INSERT INTO nested VALUES (2)`);
  await transaction.rollback();

  const { rows } = await pool.execute.query(SQL`SELECT id FROM nested`);
  assert.deepStrictEqual(rows, [{ id: 2 }]);
};

const operationAfterCloseIsRefused = async (pool: DuckDBPool) => {
  await pool.execute.query(SQL`SELECT 1`);
  await pool.close();

  await assert.rejects(pool.execute.query(SQL`SELECT 1`), (error) =>
    DumboError.isInstanceOf(error),
  );
};

const createTable = (pool: DuckDBPool) =>
  pool.execute.command(
    SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
  );

const readRows = async (pool: DuckDBPool) =>
  (await pool.execute.query(SQL`SELECT id, name FROM t ORDER BY id`)).rows;

const withConnectionRunsQuery = async (pool: DuckDBPool) => {
  const result = await pool.withConnection((connection) =>
    connection.execute.query(SQL`SELECT 1 AS one`),
  );

  assert.deepStrictEqual(result.rows, [{ one: 1 }]);
};

const connectionCommandWritesRow = async (pool: DuckDBPool) => {
  await createTable(pool);

  const result = await pool.withConnection((connection) =>
    connection.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
  );

  assert.strictEqual(result.rowCount, 1);
  assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
};

const poolQueryReadsRowsWithValues = async (pool: DuckDBPool) => {
  await createTable(pool);
  await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a'), (2, 'b')`);

  const result = await pool.execute.query(
    SQL`SELECT id, name FROM t WHERE name = ${'a'} AND id = ${1n}`,
  );

  assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
};

const poolCommandWritesRow = async (pool: DuckDBPool) => {
  await createTable(pool);

  const result = await pool.execute.command(
    SQL`INSERT INTO t VALUES (${1n}, ${'a'})`,
  );

  assert.strictEqual(result.rowCount, 1);
  assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
};

const commandWithoutValuesRunsEveryStatement = async (pool: DuckDBPool) => {
  await pool.execute.command(
    SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR); INSERT INTO t VALUES (1, 'a'); INSERT INTO t VALUES (2, 'b')`,
  );

  assert.deepStrictEqual(await readRows(pool), [
    { id: 1n, name: 'a' },
    { id: 2n, name: 'b' },
  ]);
};

const transactionCommitsAndFailingOneLeavesNone = async (pool: DuckDBPool) => {
  await createTable(pool);

  await pool.withTransaction((transaction) =>
    transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
  );
  await assert.rejects(
    pool.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`);
      throw new Error('handler failed');
    }),
    /handler failed/,
  );

  assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
};

const unsuccessfulTransactionRollsBackAndGivesResult = async (
  pool: DuckDBPool,
) => {
  await createTable(pool);

  const result = await pool.withTransaction(async (transaction) => {
    await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
    return { success: false, result: 'kept' };
  });

  assert.strictEqual(result, 'kept');
  assert.deepStrictEqual(await readRows(pool), []);
};

const closeWaitsForRunningTransaction = async (pool: DuckDBPool) => {
  await createTable(pool);
  const order: string[] = [];
  let begun!: () => void;
  const hasBegun = new Promise<void>((resolve) => (begun = resolve));
  let signal!: () => void;
  const signalled = new Promise<void>((resolve) => (signal = resolve));

  const transaction = recordSettlement(
    order,
    'transaction',
    pool.withTransaction(async (transaction) => {
      await transaction.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
      begun();
      await signalled;
      return 'done';
    }),
  );
  await hasBegun;
  const closing = recordSettlement(order, 'close', pool.close());
  await new Promise((resolve) => setTimeout(resolve, 50));
  const settledBeforeSignal = [...order];
  signal();
  const [result] = await Promise.all([transaction, closing]);

  assert.deepStrictEqual(settledBeforeSignal, []);
  assert.deepStrictEqual(order, ['transaction', 'close']);
  assert.strictEqual(result, 'done');
};

let directory: string;
let fileName: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
  fileName = path.join(directory, 'test.duckdb');
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('file', () => {
  let pool: DuckDBPool;

  beforeEach(() => {
    pool = duckdbPool({ fileName });
  });

  afterEach(async () => {
    await pool.close();
  });

  it('withConnection opens a connection that runs a query', withDeadline, () =>
    withConnectionRunsQuery(pool),
  );

  it(
    'a connection command writes a row and reports its rowCount',
    withDeadline,
    () => connectionCommandWritesRow(pool),
  );

  it(
    'a pool query reads rows with values as parameters and BIGINT as bigint',
    withDeadline,
    () => poolQueryReadsRowsWithValues(pool),
  );

  it('a pool command writes a row and reports its rowCount', withDeadline, () =>
    poolCommandWritesRow(pool),
  );

  it('a command without values runs several statements', withDeadline, () =>
    commandWithoutValuesRunsEveryStatement(pool),
  );

  it(
    'a transaction commits its rows and a failing one leaves none',
    withDeadline,
    () => transactionCommitsAndFailingOneLeavesNone(pool),
  );

  it(
    'a transaction whose handler returns success false is rolled back and gives back its result',
    withDeadline,
    () => unsuccessfulTransactionRollsBackAndGivesResult(pool),
  );

  it('close waits for a running query', withDeadline, () =>
    closeWaitsForRunningQuery(pool),
  );

  it.each([{ force: true }, { closeDeadline: 50 }])(
    'close with %o stops a query that is still running',
    withDeadline,
    (options) => closeStopsRunningQuery(pool, options),
  );

  it(
    'close by force stops every query on a connection and refuses new ones',
    withDeadline,
    () => closeStopsEveryQueryOnConnection(pool),
  );

  it('a second begin is refused and keeps the transaction', withDeadline, () =>
    secondBeginKeepsTransaction(pool),
  );

  it(
    'a nested transaction keeps the connection of the outer one',
    withDeadline,
    () => nestedTransactionKeepsConnection(pool),
  );

  it('close waits for a running transaction', withDeadline, () =>
    closeWaitsForRunningTransaction(pool),
  );

  it('an operation after close is refused', withDeadline, () =>
    operationAfterCloseIsRefused(pool),
  );
});

describe('read-only file', () => {
  let pool: DuckDBPool;

  beforeEach(async () => {
    await createTableWithRow(fileName);
    pool = duckdbPool({ fileName, readonly: true });
  });

  afterEach(async () => {
    await pool.close();
  });

  it(
    'withConnection opens a connection that runs a query',
    withDeadline,
    async () => {
      const result = await pool.withConnection((connection) =>
        connection.execute.query(SQL`SELECT 1 AS one`),
      );

      assert.deepStrictEqual(result.rows, [{ one: 1 }]);
    },
  );

  it(
    "a connection command is refused with DuckDB's read-only message",
    withDeadline,
    async () => {
      await assert.rejects(
        pool.withConnection((connection) =>
          connection.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`),
        ),
        isReadOnlyRefusal,
      );
    },
  );

  it(
    'a pool query reads rows with values as parameters and BIGINT as bigint',
    withDeadline,
    async () => {
      const result = await pool.execute.query(
        SQL`SELECT id, name FROM t WHERE name = ${'a'} AND id = ${1n}`,
      );

      assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
    },
  );

  it(
    "a pool command is refused with DuckDB's read-only message",
    withDeadline,
    async () => {
      await assert.rejects(
        pool.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`),
        isReadOnlyRefusal,
      );
    },
  );

  it('a query without values reads rows', withDeadline, async () => {
    const result = await pool.execute.query(SQL`SELECT id, name FROM t`);

    assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
  });

  it(
    "a transaction reads rows and a write in it is refused with DuckDB's read-only message",
    withDeadline,
    async () => {
      let readInTransaction: unknown;

      await assert.rejects(
        pool.withTransaction(async (transaction) => {
          readInTransaction = (
            await transaction.execute.query(SQL`SELECT id, name FROM t`)
          ).rows;
          await transaction.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`);
        }),
        isReadOnlyRefusal,
      );

      assert.deepStrictEqual(readInTransaction, [{ id: 1n, name: 'a' }]);
    },
  );

  it('close waits for a running query', withDeadline, () =>
    closeWaitsForRunningQuery(pool),
  );

  it('an operation after close is refused', withDeadline, () =>
    operationAfterCloseIsRefused(pool),
  );
});

describe(':memory:', () => {
  let pool: DuckDBPool;

  beforeEach(() => {
    pool = duckdbPool({ fileName: ':memory:' });
  });

  afterEach(async () => {
    await pool.close();
  });

  it('withConnection opens a connection that runs a query', withDeadline, () =>
    withConnectionRunsQuery(pool),
  );

  it(
    'a connection command writes a row and reports its rowCount',
    withDeadline,
    () => connectionCommandWritesRow(pool),
  );

  it(
    'a pool query reads rows with values as parameters and BIGINT as bigint',
    withDeadline,
    () => poolQueryReadsRowsWithValues(pool),
  );

  it('a pool command writes a row and reports its rowCount', withDeadline, () =>
    poolCommandWritesRow(pool),
  );

  it('a command without values runs several statements', withDeadline, () =>
    commandWithoutValuesRunsEveryStatement(pool),
  );

  it(
    'a transaction commits its rows and a failing one leaves none',
    withDeadline,
    () => transactionCommitsAndFailingOneLeavesNone(pool),
  );

  it(
    'a transaction whose handler returns success false is rolled back and gives back its result',
    withDeadline,
    () => unsuccessfulTransactionRollsBackAndGivesResult(pool),
  );

  it('close waits for a running query', withDeadline, () =>
    closeWaitsForRunningQuery(pool),
  );

  it('an operation after close is refused', withDeadline, () =>
    operationAfterCloseIsRefused(pool),
  );
});

describe('instance options', () => {
  const instanceOptions = { threads: '2', memory_limit: '1GB' };

  const readSettings = async (pool: DuckDBPool) => {
    try {
      const { rows } = await pool.execute.query<{
        threads: unknown;
        memory_limit: unknown;
      }>(
        SQL`SELECT current_setting('threads') AS threads, current_setting('memory_limit') AS memory_limit`,
      );
      return rows.map((row) => ({
        threads: String(row.threads),
        memory_limit: String(row.memory_limit),
      }));
    } finally {
      await pool.close();
    }
  };

  it(
    'threads and memory_limit reach the DuckDB instance',
    withDeadline,
    async () => {
      const settings = await readSettings(
        duckdbPool({ fileName, instanceOptions }),
      );

      assert.deepStrictEqual(settings, [
        { threads: '2', memory_limit: '953.6 MiB' },
      ]);
    },
  );

  it('a read-only pool takes the same options', withDeadline, async () => {
    await createTableWithRow(fileName);

    const settings = await readSettings(
      duckdbPool({ fileName, readonly: true, instanceOptions }),
    );

    assert.deepStrictEqual(settings, [
      { threads: '2', memory_limit: '953.6 MiB' },
    ]);
  });

  it(
    'an option DuckDB refuses fails the operation with DumboError',
    withDeadline,
    async () => {
      const pool = duckdbPool({
        fileName,
        instanceOptions: { threads: '0' },
      });

      try {
        await assert.rejects(
          pool.execute.query(SQL`SELECT 1`),
          (error) =>
            DumboError.isInstanceOf(error) &&
            error.message.includes('Failed to set config'),
        );
      } finally {
        await pool.close();
      }
    },
  );
});

describe('file lock', () => {
  const assertLockRefusal = (error: unknown) => {
    assert.ok(isLockNotAvailable(error));
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes('Could not set lock'));
    assert.ok(error.cause instanceof Error);
    assert.strictEqual(error.cause.message, error.message);
    return true;
  };

  it(
    'a pool on a file another process writes fails with LockNotAvailableError',
    withDeadline,
    async () => {
      await createTableWithRow(fileName);
      const writer = startWriterProcess(fileName);
      await writer.started;
      const pool = duckdbPool({ fileName });

      try {
        await assert.rejects(
          pool.execute.query(SQL`SELECT 1`),
          assertLockRefusal,
        );
      } finally {
        await pool.close();
        await writer.release();
      }
    },
  );

  it(
    'a read-only pool on a file another process writes fails with LockNotAvailableError',
    withDeadline,
    async () => {
      await createTableWithRow(fileName);
      const writer = startWriterProcess(fileName);
      await writer.started;
      const pool = duckdbPool({ fileName, readonly: true });

      try {
        await assert.rejects(
          pool.execute.query(SQL`SELECT 1`),
          assertLockRefusal,
        );
      } finally {
        await pool.close();
        await writer.release();
      }
    },
  );

  it(
    'a pool opens the file once the other process released it',
    withDeadline,
    async () => {
      await createTableWithRow(fileName);
      const writer = startWriterProcess(fileName);
      await writer.started;
      const pool = duckdbPool({ fileName });

      try {
        await assert.rejects(
          pool.execute.query(SQL`SELECT 1`),
          isLockNotAvailable,
        );
        assert.strictEqual(await writer.release(), 0);

        const result = await pool.execute.query(SQL`SELECT id, name FROM t`);

        assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
      } finally {
        await pool.close();
      }
    },
  );

  it(
    'two read-only processes read the same file at once',
    withDeadline,
    async () => {
      await createTableWithRow(fileName);

      const first = startReadOnlyPoolProcess(fileName);
      const second = startReadOnlyPoolProcess(fileName);
      const reads = await Promise.all([first.started, second.started]);
      const exitCodes = await Promise.all([first.release(), second.release()]);

      assert.deepStrictEqual(reads, ['read 1', 'read 1']);
      assert.deepStrictEqual(exitCodes, [0, 0]);
    },
  );

  it('close releases the file for another process', withDeadline, async () => {
    const pool = duckdbPool({ fileName });
    await pool.execute.command(SQL`CREATE TABLE t (id BIGINT)`);

    await pool.close();
    const writer = startWriterProcess(fileName);
    await writer.started;

    assert.strictEqual(await writer.release(), 0);
  });

  it('a pool does not create a missing directory', withDeadline, async () => {
    const missingDirectory = path.join(directory, 'missing');
    const pool = duckdbPool({
      fileName: path.join(missingDirectory, 'test.duckdb'),
    });

    try {
      await assert.rejects(pool.execute.query(SQL`SELECT 1`), (error) =>
        DumboError.isInstanceOf(error),
      );
    } finally {
      await pool.close();
    }

    assert.strictEqual(fs.existsSync(missingDirectory), false);
  });
});

describe('several pools in one process', () => {
  it(
    'pools on the same file see and keep each other rows',
    withDeadline,
    async () => {
      const first = duckdbPool({ fileName });
      const second = duckdbPool({ fileName });

      try {
        await createTable(first);
        assert.deepStrictEqual(await readRows(second), []);

        await first.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
        await second.execute.command(SQL`INSERT INTO t VALUES (2, 'b')`);

        const bothRows = [
          { id: 1n, name: 'a' },
          { id: 2n, name: 'b' },
        ];
        assert.deepStrictEqual(await readRows(first), bothRows);
        assert.deepStrictEqual(await readRows(second), bothRows);
      } finally {
        await first.close();
        await second.close();
      }

      const reopened = duckdbPool({ fileName });
      try {
        assert.strictEqual((await readRows(reopened)).length, 2);
      } finally {
        await reopened.close();
      }
    },
  );

  it(
    'closing one pool leaves another pool on the same file usable',
    withDeadline,
    async () => {
      const first = duckdbPool({ fileName });
      const second = duckdbPool({ fileName });

      try {
        await createTable(first);
        await readRows(second);
        await first.close();

        await second.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
        assert.deepStrictEqual(await readRows(second), [{ id: 1n, name: 'a' }]);
      } finally {
        await first.close();
        await second.close();
      }
    },
  );

  it('in-memory pools do not share tables', withDeadline, async () => {
    const first = duckdbPool({ fileName: ':memory:' });
    const second = duckdbPool({ fileName: ':memory:' });

    try {
      await createTable(first);
      await createTable(second);
      await first.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);

      assert.deepStrictEqual(await readRows(second), []);
    } finally {
      await first.close();
      await second.close();
    }
  });
});

describe('connection limit', () => {
  const mostTransactionsAtOnce = async (pool: DuckDBPool) => {
    let running = 0;
    let most = 0;

    await Promise.all(
      Array.from({ length: 10 }, () =>
        pool.withTransaction(async (transaction) => {
          most = Math.max(most, ++running);
          await transaction.execute.query(SQL`SELECT 1`);
          await new Promise((resolve) => setTimeout(resolve, 5));
          running--;
        }),
      ),
    );

    return most;
  };

  it('runs three transactions at once by default', withDeadline, async () => {
    const pool = duckdbPool({ fileName });

    try {
      assert.strictEqual(await mostTransactionsAtOnce(pool), 3);
    } finally {
      await pool.close();
    }
  });

  it(
    'runs as many transactions at once as maxConnections allows',
    withDeadline,
    async () => {
      const pool = duckdbPool({ fileName, maxConnections: 5 });

      try {
        assert.strictEqual(await mostTransactionsAtOnce(pool), 5);
      } finally {
        await pool.close();
      }
    },
  );

  it('connects again after a failed connection', withDeadline, async () => {
    const lateDirectory = path.join(directory, 'late');
    const pool = duckdbPool({
      fileName: path.join(lateDirectory, 'test.duckdb'),
      maxConnections: 1,
    });

    try {
      await assert.rejects(pool.execute.query(SQL`SELECT 1`));
      fs.mkdirSync(lateDirectory);

      const result = await pool.execute.query(SQL`SELECT 1 AS one`);
      assert.deepStrictEqual(result.rows, [{ one: 1 }]);
    } finally {
      await pool.close();
    }
  });
});

describe('one instance per pool', () => {
  it(
    'an in-memory pool keeps rows between operations',
    withDeadline,
    async () => {
      const pool = duckdbPool({ fileName: ':memory:' });

      try {
        await pool.execute.command(SQL`CREATE TABLE t (id BIGINT)`);
        await pool.execute.command(SQL`INSERT INTO t VALUES (1)`);
        const result = await pool.execute.query(SQL`SELECT id FROM t`);

        assert.deepStrictEqual(result.rows, [{ id: 1n }]);
      } finally {
        await pool.close();
      }
    },
  );
});

describe('tracing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it(
    'a query is traced as db:sql:query with its formatted SQL',
    withDeadline,
    async () => {
      vi.stubEnv('DUMBO_LOG_LEVEL', 'INFO');
      const info = vi.spyOn(tracer, 'info').mockImplementation(() => {});
      const pool = duckdbPool({ fileName: ':memory:' });

      try {
        await pool.execute.query(SQL`SELECT ${'a'} AS name`);
      } finally {
        await pool.close();
      }

      const queries = info.mock.calls.filter(
        ([eventName]) => eventName === 'db:sql:query',
      );
      assert.strictEqual(queries.length, 1);
      const [, attributes] = queries[0]!;
      assert.strictEqual(attributes?.query, 'SELECT $1 AS name');
      assert.deepStrictEqual(attributes?.params, ['a']);
      assert.strictEqual(attributes?.debugSQL, `SELECT "a" AS name`);
    },
  );
});
