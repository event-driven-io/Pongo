import assert from 'node:assert';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { InvalidOperationError, SQL } from '../../../../core';
import { sqlite3Pool } from '../../sqlite3';

const withDeadline = { timeout: 30000 };

describe('SQLite Dual Connection Pool', () => {
  const fileName = 'dual-pool-test.db';

  const cleanupDb = (file: string) => {
    try {
      fs.unlinkSync(file);
      fs.unlinkSync(`${file}-shm`);
      fs.unlinkSync(`${file}-wal`);
    } catch {
      // ignore
    }
  };

  beforeAll(() => {
    cleanupDb(fileName);
  });

  afterAll(() => {
    cleanupDb(fileName);
  });

  it(
    'creates dual pool by default for file-based databases',
    withDeadline,
    async () => {
      const pool = sqlite3Pool({ fileName });

      try {
        await pool.execute.command(
          SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
        );
        await pool.execute.command(
          SQL`INSERT INTO test (value) VALUES ('test')`,
        );

        const result = await pool.execute.query(SQL`SELECT * FROM test`);
        if (result.rows.length !== 1 || result.rows[0]?.value !== 'test') {
          throw new Error('Dual pool query failed');
        }
      } finally {
        await pool.close();
      }
    },
  );

  it('uses singleton pool for in-memory databases', withDeadline, async () => {
    const pool = sqlite3Pool({ fileName: ':memory:' });

    try {
      await pool.execute.command(
        SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
      );
      await pool.execute.command(
        SQL`INSERT INTO test (value) VALUES ('memory-test')`,
      );

      const result = await pool.execute.query(SQL`SELECT * FROM test`);
      if (result.rows.length !== 1 || result.rows[0]?.value !== 'memory-test') {
        throw new Error('In-memory pool query failed');
      }
    } finally {
      await pool.close();
    }
  });

  it(
    'allows explicit singleton pool for file-based databases',
    withDeadline,
    async () => {
      const singletonFileName = 'singleton-test.db';
      cleanupDb(singletonFileName);

      const pool = sqlite3Pool({
        fileName: singletonFileName,
        singleton: true,
      });

      try {
        await pool.execute.command(
          SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
        );
        await pool.execute.command(
          SQL`INSERT INTO test (value) VALUES ('singleton')`,
        );

        const result = await pool.execute.query(SQL`SELECT * FROM test`);
        if (result.rows.length !== 1 || result.rows[0]?.value !== 'singleton') {
          throw new Error('Singleton pool query failed');
        }
      } finally {
        await pool.close();
        cleanupDb(singletonFileName);
      }
    },
  );

  it('writes after the first write could not open the database', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-pool-'));
    const missingFolder = path.join(folder, 'missing');
    const pool = sqlite3Pool({
      fileName: path.join(missingFolder, 'test.db'),
    });
    const createTable = () =>
      pool.execute.command(SQL`CREATE TABLE test (id INTEGER PRIMARY KEY)`);

    try {
      await assert.rejects(createTable(), /unable to open database file/);
      fs.mkdirSync(missingFolder);

      await createTable();
    } finally {
      await pool.close();
      fs.rmSync(folder, { recursive: true });
    }
  });

  it('writes after the first write was aborted while the database opened', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-pool-'));
    const pool = sqlite3Pool({ fileName: path.join(folder, 'test.db') });
    const controller = new AbortController();

    try {
      const aborted = pool.execute.command(SQL`CREATE TABLE aborted (id INT)`, {
        abort: { signal: controller.signal },
      });
      controller.abort(new Error('stopped'));
      await assert.rejects(aborted, /stopped/);

      await pool.execute.command(SQL`CREATE TABLE test (id INT)`);
    } finally {
      await pool.close();
      fs.rmSync(folder, { recursive: true });
    }
  });

  it('handles concurrent reads during writes', withDeadline, async () => {
    const concurrentFileName = 'concurrent-test.db';
    cleanupDb(concurrentFileName);

    const pool = sqlite3Pool({ fileName: concurrentFileName });

    try {
      await pool.execute.command(
        SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
      );

      for (let i = 0; i < 100; i++) {
        await pool.execute.command(
          SQL`INSERT INTO test (value) VALUES (${`value-${i}`})`,
        );
      }

      const writePromise = pool.execute.command(
        SQL`INSERT INTO test (value) SELECT value || '-copy' FROM test`,
      );

      const readPromises = Array.from({ length: 10 }, (_, i) =>
        pool.execute.query(
          SQL`SELECT COUNT(*) as count FROM test WHERE id > ${i * 10}`,
        ),
      );

      await Promise.all([writePromise, ...readPromises]);

      const finalCount = await pool.execute.query(
        SQL`SELECT COUNT(*) as count FROM test`,
      );
      if (!finalCount.rows[0] || finalCount.rows[0].count !== 200) {
        throw new Error(`Expected 200 rows, got ${finalCount.rows[0]?.count}`);
      }
    } finally {
      await pool.close();
      cleanupDb(concurrentFileName);
    }
  });

  it('handles transactions with dual pool', withDeadline, async () => {
    const txFileName = 'transaction-test.db';
    cleanupDb(txFileName);

    const pool = sqlite3Pool({ fileName: txFileName });

    try {
      await pool.execute.command(
        SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
      );

      await pool.withTransaction(async (tx) => {
        await tx.execute.command(SQL`INSERT INTO test (value) VALUES ('tx1')`);
        await tx.execute.command(SQL`INSERT INTO test (value) VALUES ('tx2')`);

        const result = await tx.execute.query(
          SQL`SELECT COUNT(*) as count FROM test`,
        );
        if (!result.rows[0] || result.rows[0].count !== 2) {
          throw new Error('Transaction query failed');
        }
      });

      const finalResult = await pool.execute.query(
        SQL`SELECT COUNT(*) as count FROM test`,
      );
      if (!finalResult.rows[0] || finalResult.rows[0].count !== 2) {
        throw new Error('Transaction commit failed');
      }
    } finally {
      await pool.close();
      cleanupDb(txFileName);
    }
  });

  it('respects custom reader pool size', withDeadline, async () => {
    const customFileName = 'custom-pool-test.db';
    cleanupDb(customFileName);

    const pool = sqlite3Pool({
      fileName: customFileName,
      pooled: true,
      dual: true,
      readerPoolSize: 2,
    } as Parameters<typeof sqlite3Pool>[0]);

    try {
      await pool.execute.command(
        SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
      );
      await pool.execute.command(SQL`INSERT INTO test (value) VALUES ('test')`);

      const result = await pool.execute.query(SQL`SELECT * FROM test`);
      if (result.rows.length !== 1) {
        throw new Error('Custom pool size query failed');
      }
    } finally {
      await pool.close();
      cleanupDb(customFileName);
    }
  });

  it(
    'keeps every reader usable, whenever a request for one is aborted',
    withDeadline,
    async () => {
      const abortedFileName = 'aborted-reader-test.db';
      cleanupDb(abortedFileName);
      const options = { fileName: abortedFileName, readerPoolSize: 1 };
      const pool = sqlite3Pool(options);

      try {
        await pool.execute.query(SQL`SELECT 1`);
        for (let steps = 0; steps < 20; steps++) {
          const controller = new AbortController();
          const requested = pool.connection({
            readonly: true,
            abort: { signal: controller.signal },
          });
          for (let step = 0; step < steps; step++) await Promise.resolve();
          controller.abort(new Error('stopped'));
          await requested.then(
            (connection) => connection.close(),
            () => {},
          );

          await pool.execute.query(SQL`SELECT 1`, {
            abort: { signal: AbortSignal.timeout(1000) },
          });
        }
      } finally {
        await pool.close({ force: true });
        cleanupDb(abortedFileName);
      }
    },
  );

  it('releases connections on query errors', withDeadline, async () => {
    const errorFileName = 'error-test.db';
    cleanupDb(errorFileName);

    const pool = sqlite3Pool({ fileName: errorFileName });

    try {
      await pool.execute.command(
        SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`,
      );

      let errorCount = 0;
      const operations = Array.from({ length: 10 }, async () => {
        try {
          await pool.execute.command(
            SQL`INSERT INTO test (value) VALUES (NULL)`,
          );
        } catch {
          errorCount++;
        }
      });

      await Promise.all(operations);

      if (errorCount !== 10) {
        throw new Error(`Expected 10 errors, got ${errorCount}`);
      }

      const result = await pool.execute.query(
        SQL`SELECT COUNT(*) as count FROM test`,
      );
      if (!result.rows[0] || result.rows[0].count !== 0) {
        throw new Error('No rows should have been inserted');
      }
    } finally {
      await pool.close();
      cleanupDb(errorFileName);
    }
  });

  it('releases connections on transaction rollback', withDeadline, async () => {
    const rollbackFileName = 'rollback-test.db';
    cleanupDb(rollbackFileName);

    const pool = sqlite3Pool({ fileName: rollbackFileName });

    try {
      await pool.execute.command(
        SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`,
      );

      let rollbackCount = 0;
      const operations = Array.from({ length: 5 }, async () => {
        try {
          await pool.withTransaction(async (tx) => {
            await tx.execute.command(
              SQL`INSERT INTO test (value) VALUES ('test')`,
            );
            await tx.execute.command(
              SQL`INSERT INTO test (value) VALUES (NULL)`,
            );
          });
        } catch {
          rollbackCount++;
        }
      });

      await Promise.all(operations);

      if (rollbackCount !== 5) {
        throw new Error(`Expected 5 rollbacks, got ${rollbackCount}`);
      }

      const result = await pool.execute.query(
        SQL`SELECT COUNT(*) as count FROM test`,
      );
      if (!result.rows[0] || result.rows[0].count !== 0) {
        throw new Error('No rows should have been committed');
      }
    } finally {
      await pool.close();
      cleanupDb(rollbackFileName);
    }
  });

  it(
    'handles parallel connection creation during pool initialization',
    withDeadline,
    async () => {
      const parallelFileName = 'parallel-init-test.db';

      try {
        const readPromises = Array.from({ length: 100 }, async (_, i) => {
          const pool = sqlite3Pool({
            fileName: parallelFileName,
          });

          try {
            return await pool.execute.query(SQL`SELECT ${i} as value`);
          } catch (error) {
            return error;
          } finally {
            await pool.close();
          }
        });

        const results = await Promise.all(readPromises);

        assert.equal(results.filter((r) => r instanceof Error).length, 0);
      } finally {
        cleanupDb(parallelFileName);
      }
    },
  );

  it(
    'respects allowNestedTransactions from connectionOptions in dual pool writer',
    withDeadline,
    async () => {
      const nestedTxFileName = 'nested-tx-test.db';

      const pool = sqlite3Pool({
        fileName: nestedTxFileName,
        transactionOptions: { allowNestedTransactions: true },
      });

      try {
        await pool.execute.command(
          SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
        );

        await pool.withTransaction(async (outerTx) => {
          await outerTx.execute.command(
            SQL`INSERT INTO test (value) VALUES ('outer')`,
          );

          await outerTx.withTransaction(async (innerTx) => {
            await innerTx.execute.command(
              SQL`INSERT INTO test (value) VALUES ('inner')`,
            );
          });
        });

        const result = await pool.execute.query(
          SQL`SELECT COUNT(*) as count FROM test`,
        );
        assert.equal(result.rows[0]?.count, 2, 'Both rows should be present');
      } finally {
        await pool.close();
        cleanupDb(nestedTxFileName);
      }
    },
  );

  it(
    'dual pool writer: throws actionable error on nested withTransaction when allowNestedTransactions is false',
    withDeadline,
    async () => {
      const nestedTxFileName = 'nested-tx-no-opts-test.db';

      const pool = sqlite3Pool({ fileName: nestedTxFileName });

      try {
        await pool.execute.command(
          SQL`CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)`,
        );

        await assert.rejects(
          () =>
            pool.withTransaction(async (outerTx) => {
              await outerTx.execute.command(
                SQL`INSERT INTO test (value) VALUES ('outer')`,
              );
              await outerTx.withTransaction(async (innerTx) => {
                await innerTx.execute.command(
                  SQL`INSERT INTO test (value) VALUES ('inner')`,
                );
              });
            }),
          (err: unknown) => {
            assert.ok(
              err instanceof InvalidOperationError,
              `Expected InvalidOperationError, got ${String(err)}`,
            );
            assert.ok(
              err.message.includes('allowNestedTransactions'),
              `Error message should mention allowNestedTransactions, got: ${err.message}`,
            );
            return true;
          },
        );
      } finally {
        await pool.close();
        cleanupDb(nestedTxFileName);
      }
    },
  );
});
