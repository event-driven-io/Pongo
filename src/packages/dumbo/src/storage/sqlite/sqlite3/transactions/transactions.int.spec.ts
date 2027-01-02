import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, describe, it } from 'vitest';
import { sqlite3Connection, sqlite3Pool } from '..';
import {
  DataError,
  InvalidOperationError,
  JSONSerializer,
  SQL,
} from '../../../../core';
import { InMemorySQLiteDatabase, type SQLiteTransactionMode } from '../../core';

describe('SQLite3 Transactions', () => {
  const inMemoryfileName: string = InMemorySQLiteDatabase;

  const testDatabasePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
  );
  const fileName = path.resolve(testDatabasePath, 'test-transactions.db');

  const testCases = [
    { testName: 'in-memory', fileName: inMemoryfileName },
    { testName: 'file', fileName: fileName },
  ];

  afterEach(() => {
    if (!fs.existsSync(fileName)) {
      return;
    }
    try {
      fs.unlinkSync(fileName);
      fs.unlinkSync(`${fileName}-shm`);
      fs.unlinkSync(`${fileName}-wal`);
    } catch (error) {
      console.log('Error deleting file:', error);
    }
  });

  for (const { testName, fileName } of testCases) {
    describe(`transactions with ${testName} database`, () => {
      it('commits a nested transaction with pool', async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });
        const connection = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
          );

          const result = await connection.withTransaction<number>(async () => {
            await connection.execute.query(
              SQL`INSERT INTO test_table (id, value) VALUES (2, "test") RETURNING id`,
            );

            const result = await connection.withTransaction<number>(
              async () => {
                const result = await connection.execute.query(
                  SQL`INSERT INTO test_table (id, value) VALUES (1, "test") RETURNING id`,
                );
                return (result.rows[0]?.id as number) ?? null;
              },
            );

            return result;
          });

          assert.strictEqual(result, 1);

          const rows = await connection.execute.query(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );

          assert.strictEqual(rows.rows[0]?.count, 2);
        } finally {
          await connection.close();
          await pool.close();
        }
      });
      it('keeps the outer transaction open after a sibling nested transaction commits', async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_table (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          await pool.withTransaction(async (outerTx) => {
            await outerTx.withTransaction(async (innerTx) => {
              await innerTx.execute.command(
                SQL`INSERT INTO test_table (id, value) VALUES (1, 'first')`,
              );
            });

            await outerTx.withTransaction(async (innerTx) => {
              await innerTx.execute.command(
                SQL`INSERT INTO test_table (id, value) VALUES (2, 'second')`,
              );
            });

            await outerTx.execute.command(
              SQL`INSERT INTO test_table (id, value) VALUES (3, 'outer')`,
            );
          });

          const rows = await pool.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );
          assert.strictEqual(rows.rows[0]?.count, 3);
        } finally {
          await pool.close();
        }
      });

      it('should fail with an error if transaction nested is false', async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: false },
        });
        const connection = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
          );

          await connection.withTransaction<number>(async () => {
            await connection.execute.query(
              SQL`INSERT INTO test_table (id, value) VALUES (2, "test") RETURNING id`,
            );

            const result = await connection.withTransaction<number>(
              async () => {
                const result = await connection.execute.query(
                  SQL`INSERT INTO test_table (id, value) VALUES (1, "test") RETURNING id`,
                );
                return (result.rows[0]?.id as number) ?? null;
              },
            );

            return result;
          });
        } catch (error) {
          assert.strictEqual(
            (error as Error).message,
            'Cannot start a nested transaction: allowNestedTransactions is false. Set transactionOptions: { allowNestedTransactions: true } on your pool or connection.',
          );
        } finally {
          await connection.close();
          await pool.close();
        }
      });

      it('should try catch and roll back everything when the inner transaction errors for a pooled connection', async () => {
        const pool = sqlite3Pool({
          fileName,
          defaultTransactionMode: 'DEFERRED',
          transactionOptions: { allowNestedTransactions: true },
        });
        const connection = await pool.connection();
        const connection2 = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
          );

          try {
            await connection.withTransaction<void>(async () => {
              await connection.execute.query(
                SQL`INSERT INTO test_table (id, value) VALUES (2, "test") RETURNING id`,
              );

              await connection2.withTransaction<number>(() => {
                throw new Error('Intentionally throwing');
              });
            });
          } catch (error) {
            assert.strictEqual(
              (error as Error).message,
              'Intentionally throwing',
            );
          }
          const rows = await connection.execute.query(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );

          assert.strictEqual(rows.rows[0]?.count, 0);
        } finally {
          await connection.close();
          await pool.close();
        }
      });

      it('should try catch and roll back everything when the outer transactions errors for a pooled connection', async () => {
        const pool = sqlite3Pool({
          fileName,
          singleton: true,

          transactionOptions: { allowNestedTransactions: true },
        });
        const connection = await pool.connection();
        const connection2 = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT);`,
          );
          await connection2.execute.query(
            SQL`CREATE TABLE test_table_s (id INTEGER, value TEXT);`,
          );

          try {
            await connection.withTransaction<{
              id: null | string;
            }>(async () => {
              await connection.execute.query(
                SQL`INSERT INTO test_table (id, value) VALUES (1, "test") RETURNING id`,
              );

              await connection2.withTransaction<number>(async () => {
                const result = await connection2.execute.query(
                  SQL`INSERT INTO test_table_s (id, value) VALUES (2, "test") RETURNING id`,
                );
                return (result.rows[0]?.id as number) ?? null;
              });

              throw new Error('Intentionally throwing');
            });
          } catch (error) {
            // make sure the error is the correct one. catch but let it continue so it doesn't trigger
            // the outer errors
            assert.strictEqual(
              (error as Error).message,
              'Intentionally throwing',
            );
          }
          const rows = await connection.execute.query(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );

          assert.strictEqual(rows.rows[0]?.count, 0);
        } finally {
          await connection.close();
          await pool.close();
        }
      });

      it('commits a nested transaction with singleton pool', async () => {
        const pool = sqlite3Pool({
          fileName,
          singleton: true,

          transactionOptions: { allowNestedTransactions: true },
        });
        const connection = await pool.connection();
        const connection2 = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
          );

          const result = await connection.withTransaction<number | null>(
            async () => {
              await connection.execute.query(
                SQL`INSERT INTO test_table (id, value) VALUES (2, "test") RETURNING id`,
              );

              const result = await connection2.withTransaction<number | null>(
                async () => {
                  const result = await connection2.execute.query(
                    SQL`INSERT INTO test_table (id, value) VALUES (1, "test") RETURNING id`,
                  );
                  return (result.rows[0]?.id as number) ?? null;
                },
              );

              return result;
            },
          );

          assert.strictEqual(result, 1);

          const rows = await connection.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );

          assert.strictEqual(rows.rows[0]?.count, 2);
        } finally {
          await connection.close();
          await pool.close();
        }
      });

      it('transactions errors inside the nested inner transaction for a singleton should try catch and roll back everything', async () => {
        const pool = sqlite3Pool({
          fileName,
          defaultTransactionMode: 'DEFERRED',
          transactionOptions: { allowNestedTransactions: true },
        });
        const connection = await pool.connection();
        const connection2 = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
          );

          try {
            await connection.withTransaction<{
              id: null | string;
            }>(async () => {
              await connection.execute.query(
                SQL`INSERT INTO test_table (id, value) VALUES (2, "test") RETURNING id`,
              );

              const result = await connection2.withTransaction<{
                id: null | string;
              }>(() => {
                throw new Error('Intentionally throwing');
              });

              return { success: true, result: result };
            });
          } catch (error) {
            assert.strictEqual(
              (error as Error).message,
              'Intentionally throwing',
            );
          }

          const rows = await connection.execute.query(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );

          assert.strictEqual(rows.rows[0]?.count, 0);
        } finally {
          await connection.close();
          await pool.close();
        }
      });

      it('transactions errors inside the outer transaction for a singleton should try catch and roll back everything', async () => {
        const pool = sqlite3Pool({
          fileName,
          singleton: true,
          transactionOptions: { allowNestedTransactions: true },
        });
        const connection = await pool.connection();
        const connection2 = await pool.connection();

        try {
          await connection.execute.query(
            SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
          );

          try {
            await connection.withTransaction<{
              id: null | string;
            }>(async () => {
              await connection.execute.query(
                SQL`INSERT INTO test_table (id, value) VALUES (1, "test") RETURNING id`,
              );

              await connection2.withTransaction<number>(async () => {
                const result = await connection2.execute.query(
                  SQL`INSERT INTO test_table (id, value) VALUES (2, "test") RETURNING id`,
                );
                return (result.rows[0]?.id as number) ?? null;
              });

              throw new Error('Intentionally throwing');
            });
          } catch (error) {
            // make sure the error is the correct one. catch but let it continue so it doesn't trigger
            // the outer errors
            assert.strictEqual(
              (error as Error).message,
              'Intentionally throwing',
            );
          }
          const rows = await connection.execute.query(
            SQL`SELECT COUNT(*) as count FROM test_table`,
          );

          assert.strictEqual(rows.rows[0]?.count, 0);
        } finally {
          await connection.close();
          await pool.close();
        }
      });

      it('refuses a transaction mode SQLite does not have, so it cannot add SQL', async () => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_mode_refused (id INTEGER PRIMARY KEY)`,
          );

          await assert.rejects(
            () =>
              pool.withTransaction<void>(
                () => Promise.resolve({ success: true, result: undefined }),
                {
                  mode: 'IMMEDIATE TRANSACTION; DROP TABLE test_mode_refused; --' as SQLiteTransactionMode,
                },
              ),
            (error: unknown) =>
              error instanceof DataError &&
              error.message ===
                'Unknown SQLite transaction mode: IMMEDIATE TRANSACTION; DROP TABLE test_mode_refused; --',
          );

          const tables = await pool.execute.query<{ name: string }>(
            SQL`SELECT name FROM sqlite_master WHERE name = 'test_mode_refused'`,
          );
          assert.strictEqual(tables.rows.length, 1);
        } finally {
          await pool.close();
        }
      });

      it('accepts transaction mode DEFERRED', async () => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_mode (id INTEGER PRIMARY KEY, value TEXT)`,
          );
          await pool.execute.command(
            SQL`INSERT INTO test_mode (id, value) VALUES (1, 'test')`,
          );

          await pool.withTransaction<void>(
            async (tx) => {
              const result = await tx.execute.query(
                SQL`SELECT value FROM test_mode WHERE id = 1`,
              );
              assert.strictEqual(result.rows[0]?.value, 'test');
              return { success: true, result: undefined };
            },
            { mode: 'DEFERRED' },
          );
        } finally {
          await pool.close();
        }
      });

      it('accepts transaction mode IMMEDIATE', async () => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_mode_imm (id INTEGER PRIMARY KEY, value TEXT)`,
          );
          await pool.execute.command(
            SQL`INSERT INTO test_mode_imm (id, value) VALUES (1, 'test')`,
          );

          await pool.withTransaction<void>(
            async (tx) => {
              const result = await tx.execute.query(
                SQL`SELECT value FROM test_mode_imm WHERE id = 1`,
              );
              assert.strictEqual(result.rows[0]?.value, 'test');
              return { success: true, result: undefined };
            },
            { mode: 'IMMEDIATE' },
          );
        } finally {
          await pool.close();
        }
      });

      it('accepts transaction mode EXCLUSIVE', async () => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_mode_exc (id INTEGER PRIMARY KEY, value TEXT)`,
          );
          await pool.execute.command(
            SQL`INSERT INTO test_mode_exc (id, value) VALUES (1, 'test')`,
          );

          await pool.withTransaction<void>(
            async (tx) => {
              const result = await tx.execute.query(
                SQL`SELECT value FROM test_mode_exc WHERE id = 1`,
              );
              assert.strictEqual(result.rows[0]?.value, 'test');
              return { success: true, result: undefined };
            },
            { mode: 'EXCLUSIVE' },
          );
        } finally {
          await pool.close();
        }
      });

      it('accepts readonly in transaction options', async () => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_readonly (id INTEGER PRIMARY KEY, value TEXT)`,
          );
          await pool.execute.command(
            SQL`INSERT INTO test_readonly (id, value) VALUES (1, 'test')`,
          );

          await pool.withTransaction<void>(
            async (tx) => {
              const result = await tx.execute.query(
                SQL`SELECT value FROM test_readonly WHERE id = 1`,
              );
              assert.strictEqual(result.rows[0]?.value, 'test');
              return { success: true, result: undefined };
            },
            { readonly: true },
          );
        } finally {
          await pool.close();
        }
      });

      it('accepts both mode and readonly in transaction options', async () => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE test_mode_readonly (id INTEGER PRIMARY KEY, value TEXT)`,
          );
          await pool.execute.command(
            SQL`INSERT INTO test_mode_readonly (id, value) VALUES (1, 'test')`,
          );

          await pool.withTransaction<void>(
            async (tx) => {
              const result = await tx.execute.query(
                SQL`SELECT value FROM test_mode_readonly WHERE id = 1`,
              );
              assert.strictEqual(result.rows[0]?.value, 'test');
              return { success: true, result: undefined };
            },
            { mode: 'DEFERRED', readonly: true },
          );
        } finally {
          await pool.close();
        }
      });
    });
  }

  describe('concurrent transactions on dual pool', () => {
    for (const { testName, fileName } of testCases) {
      it(`serializes concurrent withTransaction calls with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE concurrent_test (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          const concurrentInserts = Array.from({ length: 20 }, (_, i) =>
            pool.withTransaction(async (tx) => {
              await tx.execute.command(
                SQL`INSERT INTO concurrent_test (id, value) VALUES (${i + 1}, ${`value-${i + 1}`})`,
              );
            }),
          );

          await Promise.all(concurrentInserts);

          const rows = await pool.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*) as count FROM concurrent_test`,
          );
          assert.strictEqual(rows.rows[0]?.count, 20);
        } finally {
          await pool.close();
        }
      });

      it(`does not let concurrent withTransaction callbacks overlap with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE transaction_overlap (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          let releaseFirstTransaction: () => void = () => {};
          let firstTransactionEntered: () => void = () => {};
          const firstCanFinish = new Promise<void>((resolve) => {
            releaseFirstTransaction = resolve;
          });
          const firstEntered = new Promise<void>((resolve) => {
            firstTransactionEntered = resolve;
          });

          const entered: string[] = [];

          const first = pool.withTransaction(async (tx) => {
            entered.push('first');
            firstTransactionEntered();
            await tx.execute.command(
              SQL`INSERT INTO transaction_overlap (id, value) VALUES (1, 'first')`,
            );
            await firstCanFinish;
          });

          await firstEntered;

          const second = pool.withTransaction(async (tx) => {
            entered.push('second');
            await tx.execute.command(
              SQL`INSERT INTO transaction_overlap (id, value) VALUES (2, 'second')`,
            );
          });

          await new Promise((resolve) => setTimeout(resolve, 25));
          assert.deepStrictEqual(entered, ['first']);

          releaseFirstTransaction();
          await Promise.all([first, second]);

          assert.deepStrictEqual(entered, ['first', 'second']);

          const rows = await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM transaction_overlap ORDER BY id`,
          );
          assert.deepStrictEqual(
            rows.rows.map((row) => row.id),
            [1, 2],
          );
        } finally {
          await pool.close();
        }
      });

      it(`keeps a root-pool write inside the active transaction callback with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE plain_isolation (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          await assert.rejects(
            () =>
              pool.withTransaction(async (tx) => {
                await tx.execute.command(
                  SQL`INSERT INTO plain_isolation (id, value) VALUES (1, 'tx-row')`,
                );
                await Promise.resolve();
                await pool.execute.command(
                  SQL`INSERT INTO plain_isolation (id, value) VALUES (2, 'plain-row')`,
                );
                throw new Error('tx intentional rollback');
              }),
            /tx intentional rollback/,
          );

          const rows = await pool.execute.query<{
            id: number;
            value: string;
          }>(SQL`SELECT id, value FROM plain_isolation ORDER BY id`);

          assert.deepStrictEqual(rows.rows, []);
        } finally {
          await pool.close();
        }
      });

      it(`queues a root-pool write started outside the active transaction callback with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE parallel_plain_isolation (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          let releaseTx: () => void = () => {};
          let plainMayStart: () => void = () => {};
          const txMayProceed = new Promise<void>((resolve) => {
            releaseTx = resolve;
          });
          const plainCanStart = new Promise<void>((resolve) => {
            plainMayStart = resolve;
          });

          const txPromise = pool.withTransaction(async (tx) => {
            await tx.execute.command(
              SQL`INSERT INTO parallel_plain_isolation (id, value) VALUES (1, 'tx-row')`,
            );
            plainMayStart();
            await txMayProceed;
            throw new Error('tx intentional rollback');
          });

          await plainCanStart;

          const plainWritePromise = pool.execute.command(
            SQL`INSERT INTO parallel_plain_isolation (id, value) VALUES (2, 'plain-row')`,
          );

          releaseTx();

          await assert.rejects(txPromise, /tx intentional rollback/);
          await plainWritePromise;

          const rows = await pool.execute.query<{
            id: number;
            value: string;
          }>(SQL`SELECT id, value FROM parallel_plain_isolation ORDER BY id`);

          assert.deepStrictEqual(rows.rows, [{ id: 2, value: 'plain-row' }]);
        } finally {
          await pool.close();
        }
      });

      it(`isolates a failing parallel transaction from a successful one with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE isolation_test (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          const a = pool.withTransaction(async (tx) => {
            await tx.execute.command(
              SQL`INSERT INTO isolation_test (id, value) VALUES (1, 'a-commits')`,
            );
          });

          const b = pool.withTransaction(async (tx) => {
            await tx.execute.command(
              SQL`INSERT INTO isolation_test (id, value) VALUES (2, 'b-rolls-back')`,
            );
            throw new Error('B intentional failure');
          });

          const results = await Promise.allSettled([a, b]);

          assert.strictEqual(results[0]?.status, 'fulfilled');
          assert.strictEqual(results[1]?.status, 'rejected');
          assert.match(
            (results[1].reason as Error).message,
            /B intentional failure/,
          );

          const rows = await pool.execute.query<{
            id: number;
            value: string;
          }>(SQL`SELECT id, value FROM isolation_test ORDER BY id`);

          assert.deepStrictEqual(
            rows.rows.map((r) => r.value),
            ['a-commits'],
          );
        } finally {
          await pool.close();
        }
      });

      it(`saves nothing and refuses to commit when a nested transaction rolled back without savepoints with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE nested_no_savepoints (id INTEGER PRIMARY KEY)`,
          );

          await assert.rejects(
            pool.withTransaction(async (tx) => {
              await tx.execute.command(
                SQL`INSERT INTO nested_no_savepoints (id) VALUES (1)`,
              );
              await tx.withTransaction(async (nestedTx) => {
                await nestedTx.execute.command(
                  SQL`INSERT INTO nested_no_savepoints (id) VALUES (2)`,
                );
                return { success: false, result: undefined };
              });
              await tx.execute.command(
                SQL`INSERT INTO nested_no_savepoints (id) VALUES (3)`,
              );
            }),
            /a nested transaction in it was rolled back/,
          );

          const rows = await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM nested_no_savepoints ORDER BY id`,
          );
          assert.deepStrictEqual(
            rows.rows.map((row) => row.id),
            [],
          );
        } finally {
          await pool.close();
        }
      });

      it(`rolls back only nested work when savepoints are enabled with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: {
            allowNestedTransactions: true,
            useSavepoints: true,
          },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE nested_savepoints (id INTEGER PRIMARY KEY)`,
          );

          await pool.withTransaction(async (tx) => {
            await tx.execute.command(
              SQL`INSERT INTO nested_savepoints (id) VALUES (1)`,
            );
            await tx.withTransaction(async (nestedTx) => {
              await nestedTx.execute.command(
                SQL`INSERT INTO nested_savepoints (id) VALUES (2)`,
              );
              return { success: false, result: undefined };
            });
            await tx.execute.command(
              SQL`INSERT INTO nested_savepoints (id) VALUES (3)`,
            );
          });

          const rows = await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM nested_savepoints ORDER BY id`,
          );
          assert.deepStrictEqual(
            rows.rows.map((row) => row.id),
            [1, 3],
          );
        } finally {
          await pool.close();
        }
      });

      it(
        `allows pool.withConnection reentry from inside pool.withTransaction with ${testName} database`,
        { timeout: 5000 },
        async () => {
          const pool = sqlite3Pool({
            fileName,
            transactionOptions: { allowNestedTransactions: true },
          });

          try {
            await pool.execute.command(
              SQL`CREATE TABLE reentry_with_conn (id INTEGER PRIMARY KEY, value TEXT)`,
            );

            await pool.withTransaction(async (tx) => {
              await tx.execute.command(
                SQL`INSERT INTO reentry_with_conn (id, value) VALUES (1, 'outer')`,
              );

              await pool.withConnection(async (conn) => {
                await conn.execute.command(
                  SQL`INSERT INTO reentry_with_conn (id, value) VALUES (2, 'inner')`,
                );
              });
            });

            const rows = await pool.execute.query<{ count: number }>(
              SQL`SELECT COUNT(*) as count FROM reentry_with_conn`,
            );
            assert.strictEqual(rows.rows[0]?.count, 2);
          } finally {
            await pool.close();
          }
        },
      );

      it(
        `allows pool.execute.command reentry from inside pool.withTransaction with ${testName} database`,
        { timeout: 5000 },
        async () => {
          const pool = sqlite3Pool({
            fileName,
            transactionOptions: { allowNestedTransactions: true },
          });

          try {
            await pool.execute.command(
              SQL`CREATE TABLE reentry_with_cmd (id INTEGER PRIMARY KEY, value TEXT)`,
            );

            await pool.withTransaction(async (tx) => {
              await tx.execute.command(
                SQL`INSERT INTO reentry_with_cmd (id, value) VALUES (1, 'outer')`,
              );

              await pool.execute.command(
                SQL`INSERT INTO reentry_with_cmd (id, value) VALUES (2, 'inner-plain')`,
              );
            });

            const rows = await pool.execute.query<{ count: number }>(
              SQL`SELECT COUNT(*) as count FROM reentry_with_cmd`,
            );
            assert.strictEqual(rows.rows[0]?.count, 2);
          } finally {
            await pool.close();
          }
        },
      );

      it(
        `allows nested tx.withTransaction with ${testName} database`,
        { timeout: 5000 },
        async () => {
          const pool = sqlite3Pool({
            fileName,
            transactionOptions: { allowNestedTransactions: true },
          });

          try {
            await pool.execute.command(
              SQL`CREATE TABLE reentry_nested_tx (id INTEGER PRIMARY KEY, value TEXT)`,
            );

            await pool.withTransaction(async (outerTx) => {
              await outerTx.execute.command(
                SQL`INSERT INTO reentry_nested_tx (id, value) VALUES (1, 'outer')`,
              );

              await outerTx.withTransaction(async (innerTx) => {
                await innerTx.execute.command(
                  SQL`INSERT INTO reentry_nested_tx (id, value) VALUES (2, 'inner')`,
                );
              });
            });

            const rows = await pool.execute.query<{ count: number }>(
              SQL`SELECT COUNT(*) as count FROM reentry_nested_tx`,
            );
            assert.strictEqual(rows.rows[0]?.count, 2);
          } finally {
            await pool.close();
          }
        },
      );

      it(
        `allows nested pool.withConnection inside connection.withTransaction with ${testName} database`,
        { timeout: 5000 },
        async () => {
          const pool = sqlite3Pool({
            fileName,
            transactionOptions: { allowNestedTransactions: true },
          });

          try {
            await pool.execute.command(
              SQL`CREATE TABLE reentry_emmett (id INTEGER PRIMARY KEY, value TEXT)`,
            );

            await pool.withConnection(async (outerConn) => {
              await outerConn.withTransaction(async (outerTx) => {
                await outerTx.execute.command(
                  SQL`INSERT INTO reentry_emmett (id, value) VALUES (1, 'outer-tx')`,
                );

                await pool.withConnection(async (innerConn) => {
                  await innerConn.withTransaction(async (innerTx) => {
                    await innerTx.execute.command(
                      SQL`INSERT INTO reentry_emmett (id, value) VALUES (2, 'inner-tx')`,
                    );
                  });
                });
              });
            });

            const rows = await pool.execute.query<{ count: number }>(
              SQL`SELECT COUNT(*) as count FROM reentry_emmett`,
            );
            assert.strictEqual(rows.rows[0]?.count, 2);
          } finally {
            await pool.close();
          }
        },
      );

      it(`serializes concurrent withConnection writes with ${testName} database`, async () => {
        const pool = sqlite3Pool({
          fileName,
          transactionOptions: { allowNestedTransactions: true },
        });

        try {
          await pool.execute.command(
            SQL`CREATE TABLE concurrent_conn_test (id INTEGER PRIMARY KEY, value TEXT)`,
          );

          const concurrentOps = Array.from({ length: 20 }, (_, i) =>
            pool.withConnection(
              async (connection) => {
                await connection.withTransaction(async () => {
                  await connection.execute.command(
                    SQL`INSERT INTO concurrent_conn_test (id, value) VALUES (${i + 1}, ${`value-${i + 1}`})`,
                  );
                });
              },
              { readonly: false },
            ),
          );

          await Promise.all(concurrentOps);

          const rows = await pool.execute.query<{ count: number }>(
            SQL`SELECT COUNT(*) as count FROM concurrent_conn_test`,
          );
          assert.strictEqual(rows.rows[0]?.count, 20);
        } finally {
          await pool.close();
        }
      });
    }
  });

  describe('transaction modes', () => {
    it('uses IMMEDIATE mode by default', async () => {
      const pool = sqlite3Pool({ fileName: inMemoryfileName });
      const connection = await pool.connection();

      try {
        await connection.execute.query(
          SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
        );

        await connection.withTransaction(async () => {
          await connection.execute.query(
            SQL`INSERT INTO test_table (id, value) VALUES (1, "test")`,
          );
        });

        const rows = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*) as count FROM test_table`,
        );
        assert.strictEqual(rows.rows[0]?.count, 1);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('can override to DEFERRED mode', async () => {
      const pool = sqlite3Pool({ fileName: inMemoryfileName });
      const connection = await pool.connection();

      try {
        await connection.execute.query(
          SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
        );

        await connection.withTransaction(
          async () => {
            await connection.execute.query(
              SQL`INSERT INTO test_table (id, value) VALUES (1, "test")`,
            );
          },
          { mode: 'DEFERRED' },
        );

        const rows = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*) as count FROM test_table`,
        );
        assert.strictEqual(rows.rows[0]?.count, 1);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('can override to EXCLUSIVE mode', async () => {
      const pool = sqlite3Pool({ fileName: inMemoryfileName });
      const connection = await pool.connection();

      try {
        await connection.execute.query(
          SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
        );

        await connection.withTransaction(
          async () => {
            await connection.execute.query(
              SQL`INSERT INTO test_table (id, value) VALUES (1, "test")`,
            );
          },
          { mode: 'EXCLUSIVE' },
        );

        const rows = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*) as count FROM test_table`,
        );
        assert.strictEqual(rows.rows[0]?.count, 1);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('respects defaultTransactionMode from connection options', async () => {
      const pool = sqlite3Pool({
        fileName: inMemoryfileName,
        defaultTransactionMode: 'DEFERRED',
      });
      const connection = await pool.connection();

      try {
        await connection.execute.query(
          SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
        );

        await connection.withTransaction(async () => {
          await connection.execute.query(
            SQL`INSERT INTO test_table (id, value) VALUES (1, "test")`,
          );
        });

        const rows = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*) as count FROM test_table`,
        );
        assert.strictEqual(rows.rows[0]?.count, 1);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('transaction option mode overrides defaultTransactionMode', async () => {
      const pool = sqlite3Pool({
        fileName: inMemoryfileName,
        defaultTransactionMode: 'DEFERRED',
      });
      const connection = await pool.connection();

      try {
        await connection.execute.query(
          SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
        );

        await connection.withTransaction(
          async () => {
            await connection.execute.query(
              SQL`INSERT INTO test_table (id, value) VALUES (1, "test")`,
            );
          },
          { mode: 'IMMEDIATE' },
        );

        const rows = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*) as count FROM test_table`,
        );
        assert.strictEqual(rows.rows[0]?.count, 1);
      } finally {
        await connection.close();
        await pool.close();
      }
    });
  });

  describe('transaction abort', () => {
    it('honors an already-aborted default transaction option', async () => {
      const controller = new AbortController();
      const abortReason = new Error('default SQLite transaction aborted');
      controller.abort(abortReason);
      const pool = sqlite3Pool({
        fileName,
        transactionOptions: { abort: { signal: controller.signal } },
      });
      const connection = await pool.connection();
      let callbackCalled = false;

      try {
        await assert.rejects(
          () =>
            connection.withTransaction(() => {
              callbackCalled = true;
              return Promise.resolve();
            }),
          (error) => error === abortReason,
        );
        assert.strictEqual(callbackCalled, false);
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('rejects begin when aborted after creating an explicit transaction', async () => {
      const controller = new AbortController();
      const abortReason = new Error('SQLite transaction aborted before begin');
      const pool = sqlite3Pool({ fileName });
      const connection = await pool.connection();

      try {
        const transaction = connection.transaction({
          abort: { signal: controller.signal },
        });
        controller.abort(abortReason);

        await assert.rejects(
          () => transaction.begin(),
          (error) => error === abortReason,
        );

        await connection.withTransaction(() => Promise.resolve());
      } finally {
        await connection.close();
        await pool.close();
      }
    });

    it('rolls back when aborted during a callback that ignores its context', async () => {
      const controller = new AbortController();
      const abortReason = new Error(
        'SQLite transaction aborted during callback',
      );
      const pool = sqlite3Pool({ fileName });
      const connection = await pool.connection();

      try {
        await connection.execute.command(
          SQL`CREATE TABLE abort_context_test (id INTEGER PRIMARY KEY)`,
        );

        await assert.rejects(
          () =>
            connection.withTransaction(
              async (transaction) => {
                await transaction.execute.command(
                  SQL`INSERT INTO abort_context_test (id) VALUES (1)`,
                );
                controller.abort(abortReason);
              },
              { abort: { signal: controller.signal } },
            ),
          (error) => error === abortReason,
        );

        const result = await connection.execute.query<{ count: number }>(
          SQL`SELECT COUNT(*) AS count FROM abort_context_test`,
        );
        assert.strictEqual(result.rows[0]?.count, 0);
      } finally {
        await connection.close();
        await pool.close();
      }
    });
  });

  it('starts a fresh transaction after a lock prevents begin', async () => {
    const blockerPool = sqlite3Pool({
      fileName,
      pragmaOptions: { busy_timeout: 1 },
    });
    const contenderPool = sqlite3Pool({
      fileName,
      pragmaOptions: { busy_timeout: 1 },
    });
    const blockerConnection = await blockerPool.connection();
    const contenderConnection = await contenderPool.connection();
    const blockerTransaction = blockerConnection.transaction({
      mode: 'IMMEDIATE',
    });
    let blockerStarted = false;

    try {
      await blockerConnection.execute.command(
        SQL`CREATE TABLE test_table (id INTEGER, value TEXT)`,
      );
      await blockerTransaction.begin();
      blockerStarted = true;
      await blockerTransaction.execute.command(
        SQL`INSERT INTO test_table (id, value) VALUES (1, 'blocking')`,
      );

      await assert.rejects(
        () =>
          contenderConnection.withTransaction(() => Promise.resolve(), {
            mode: 'IMMEDIATE',
          }),
        /busy|locked/i,
      );

      await blockerTransaction.rollback();
      blockerStarted = false;

      await contenderConnection.withTransaction(async (transaction) => {
        await transaction.execute.command(
          SQL`INSERT INTO test_table (id, value) VALUES (2, 'recovered')`,
        );
      });

      const result = await contenderConnection.execute.query<{ id: number }>(
        SQL`SELECT id FROM test_table ORDER BY id`,
      );
      assert.deepStrictEqual(result.rows, [{ id: 2 }]);
    } finally {
      if (blockerStarted) await blockerTransaction.rollback();
      await contenderConnection.close();
      await blockerConnection.close();
      await contenderPool.close();
      await blockerPool.close();
    }
  });

  describe.each(testCases)(
    'transactions that end with an error with $testName database',
    ({ fileName }) => {
      const withDatabase = async (
        handle: (pool: ReturnType<typeof sqlite3Pool>) => Promise<void>,
      ) => {
        const pool = sqlite3Pool({ fileName });
        try {
          await pool.execute.command(
            SQL`CREATE TABLE parents (id INTEGER PRIMARY KEY)`,
          );
          await pool.execute.command(
            SQL`CREATE TABLE children (parent_id INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await handle(pool);
        } finally {
          await pool.close();
        }
      };

      const parentIds = async (pool: ReturnType<typeof sqlite3Pool>) =>
        (
          await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM parents ORDER BY id`,
          )
        ).rows.map(({ id }) => id);

      const refusedAtCommit = SQL`INSERT INTO children (parent_id) VALUES (99)`;

      it('a refused commit rolls back, so a rollback after it is harmless and the next transaction works', () =>
        withDatabase(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          await transaction.execute.command(
            SQL`INSERT INTO parents (id) VALUES (1)`,
          );
          await transaction.execute.command(refusedAtCommit);

          await assert.rejects(transaction.commit(), /FOREIGN KEY/);
          await transaction.rollback();

          await pool.withTransaction(({ execute }) =>
            execute.command(SQL`INSERT INTO parents (id) VALUES (2)`),
          );
          assert.deepStrictEqual(await parentIds(pool), [2]);
        }));

      it('a commit refused in withTransaction leaves the pool usable', () =>
        withDatabase(async (pool) => {
          await assert.rejects(
            pool.withTransaction(({ execute }) =>
              execute.command(refusedAtCommit),
            ),
            /FOREIGN KEY/,
          );

          await pool.withTransaction(({ execute }) =>
            execute.command(SQL`INSERT INTO parents (id) VALUES (2)`),
          );
          assert.deepStrictEqual(await parentIds(pool), [2]);
        }));

      it('ending a transaction whose begin was refused leaves the running one alone', () =>
        withDatabase(async (pool) => {
          const connection = await pool.connection();
          const running = connection.transaction();
          const refused = connection.transaction();
          await running.begin();
          await running.execute.command(
            SQL`INSERT INTO parents (id) VALUES (1)`,
          );

          await assert.rejects(refused.begin(), /allowNestedTransactions/);
          await assert.rejects(refused.commit(), InvalidOperationError);
          await refused.rollback();

          await running.execute.command(
            SQL`INSERT INTO parents (id) VALUES (2)`,
          );
          await running.commit();
          assert.deepStrictEqual(await parentIds(pool), [1, 2]);

          await assert.rejects(refused.begin(), /already completed/);
          await pool.withTransaction(({ execute }) =>
            execute.command(SQL`INSERT INTO parents (id) VALUES (3)`),
          );
          assert.deepStrictEqual(await parentIds(pool), [1, 2, 3]);
          await connection.close();
        }));
    },
  );

  const poolKinds = [
    {
      testName: 'in memory',
      open: () => ({ pool: sqlite3Pool({ fileName: InMemorySQLiteDatabase }) }),
    },
    {
      testName: 'on a file',
      open: () => ({ pool: sqlite3Pool({ fileName }) }),
    },
    {
      testName: 'on a supplied connection',
      open: async () => {
        const owner = sqlite3Pool({ fileName: InMemorySQLiteDatabase });
        return {
          pool: sqlite3Pool({ connection: await owner.connection() }),
          owner,
        };
      },
    },
  ];

  describe.each(poolKinds)(
    'a transaction from a pool $testName',
    ({ open }) => {
      type Pool = ReturnType<typeof sqlite3Pool>;

      const withPool = async (handle: (pool: Pool) => Promise<void>) => {
        const { pool, owner }: { pool: Pool; owner?: Pool } = await open();
        try {
          await pool.execute.command(SQL`CREATE TABLE kept_rows (id INTEGER)`);
          await handle(pool);
        } finally {
          await pool.close();
          await owner?.close();
        }
      };

      const insert = ({ execute }: Pick<Pool, 'execute'>, id: number) =>
        execute.command(
          SQL`INSERT INTO kept_rows VALUES (${SQL.plain(`${id}`)})`,
        );

      const keptRows = async (pool: Pool) =>
        (
          await pool.execute.query<{ id: number }>(
            SQL`SELECT id FROM kept_rows ORDER BY id`,
          )
        ).rows.map(({ id }) => Number(id));

      const assertNextTransactionWorks = async (
        pool: Pool,
        expected: number[],
      ) => {
        await pool.withTransaction(async (next) => {
          await insert(next, 100);
        });
        assert.deepStrictEqual(await keptRows(pool), [...expected, 100]);
      };

      it.each([
        { outcome: 'commits', failure: undefined, expected: [1, 2] },
        { outcome: 'rolls back', failure: new Error('stop'), expected: [] },
      ])(
        'stays open when a nested withTransaction ends, and then $outcome',
        ({ failure, expected }) =>
          withPool(async (pool) => {
            const transaction = pool.transaction({
              allowNestedTransactions: true,
            });
            await transaction.withTransaction(async (nested) => {
              await insert(nested, 1);
            });
            await insert(transaction, 2);
            if (failure) await transaction.rollback(failure);
            else await transaction.commit();

            await assertNextTransactionWorks(pool, expected);
          }),
      );

      it('stays open when its withTransaction ends, until it is committed', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await transaction.withTransaction(async (nested) => {
            await insert(nested, 1);
          });
          await insert(transaction, 2);
          await transaction.commit();

          await assert.rejects(insert(transaction, 3), InvalidOperationError);
          await assertNextTransactionWorks(pool, [1, 2]);
        }));

      it('begins with its first query when begin was not called', () =>
        withPool(async (pool) => {
          const committed = pool.transaction();
          await insert(committed, 1);
          await committed.commit();
          const rolledBack = pool.transaction();
          await insert(rolledBack, 2);
          await rolledBack.rollback();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('ends with one commit when begin was called again', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await transaction.begin();
          await insert(transaction, 1);
          await transaction.begin();
          await transaction.commit();

          await assert.rejects(transaction.commit(), /already completed/);
          await assertNextTransactionWorks(pool, [1]);
        }));

      it('begins the outer transaction when a nested one is used first', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const nested = transaction.transaction();
          await insert(nested, 1);
          await nested.commit();
          await insert(transaction, 2);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('refuses a nested transaction that is used after the outer one ended', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const nested = transaction.transaction();
          await insert(nested, 1);
          await transaction.commit();

          await assert.rejects(insert(nested, 2), InvalidOperationError);
          await assert.rejects(nested.commit(), InvalidOperationError);
          await assertNextTransactionWorks(pool, [1]);
        }));

      it('says that the outer transaction has completed when a nested one starts after it ended', () =>
        withPool((pool) =>
          pool.withConnection(async (connection) => {
            for (const source of [pool, connection]) {
              const transaction = source.transaction({
                allowNestedTransactions: true,
              });
              await transaction.begin();
              await transaction.commit();

              await assert.rejects(
                transaction.withTransaction((nested) => insert(nested, 1)),
                /Cannot start a nested transaction in a transaction that has already completed/,
              );
            }
          }),
        ));

      it('includes a nested query that still runs when the outer one commits', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const nested = transaction.transaction();
          await nested.begin();
          const inserting = insert(nested, 1);
          await transaction.commit();
          await inserting;

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('refuses to commit when a nested withTransaction failed without savepoints', () =>
        withPool(async (pool) => {
          const failure = new Error('failed');
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          await insert(transaction, 1);
          await assert.rejects(
            transaction.withTransaction(async (nested) => {
              await insert(nested, 2);
              throw failure;
            }),
            failure,
          );

          await assert.rejects(
            transaction.commit(),
            (error) =>
              error instanceof InvalidOperationError &&
              /useSavepoints/.test(error.message) &&
              error.cause === failure,
          );
          await assertNextTransactionWorks(pool, []);
        }));

      it('commits the rest when a nested withTransaction failed with savepoints', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          await insert(transaction, 1);
          await assert.rejects(
            transaction.withTransaction(async (nested) => {
              await insert(nested, 2);
              throw new Error('failed');
            }),
          );
          await transaction.commit();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('keeps the error of a nested withTransaction that fails the outer one', () =>
        withPool(async (pool) => {
          const failure = new Error('failed');
          await assert.rejects(
            pool.withTransaction(
              (transaction) =>
                transaction.withTransaction(async (nested) => {
                  await insert(nested, 1);
                  throw failure;
                }),
              { allowNestedTransactions: true },
            ),
            failure,
          );

          await assertNextTransactionWorks(pool, []);
        }));

      it('refuses a nested transaction with savepoints while another one is open', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          const results = await Promise.allSettled([
            transaction.withTransaction((nested) => insert(nested, 1)),
            transaction.withTransaction((nested) => insert(nested, 2)),
          ]);
          await transaction.commit();

          assert.deepStrictEqual(
            results.map(({ status }) => status),
            ['fulfilled', 'rejected'],
          );
          await assertNextTransactionWorks(pool, [1]);
        }));

      it('refuses to commit when a savepoint rollback also undid other queries', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            useSavepoints: true,
          });
          const nested = transaction.transaction();
          await nested.begin();
          await insert(transaction, 1);
          await nested.rollback();

          await assert.rejects(transaction.commit(), InvalidOperationError);
          await assertNextTransactionWorks(pool, []);
        }));

      it.each(['connection', 'transaction'] as const)(
        'saves the rest when a nested transaction from the %s fails after one inside it committed',
        (source) =>
          withPool(async (pool) => {
            await pool.withConnection((connection) =>
              connection.withTransaction(
                async (transaction) => {
                  await insert(transaction, 1);
                  const outer = { connection, transaction }[source];
                  await assert.rejects(
                    outer.withTransaction(async (nested) => {
                      await insert(nested, 2);
                      await connection.withTransaction((inner) =>
                        insert(inner, 3),
                      );
                      throw new Error('failed');
                    }),
                    /failed/,
                  );
                },
                { allowNestedTransactions: true, useSavepoints: true },
              ),
            );
            await assertNextTransactionWorks(pool, [1]);
          }),
      );

      it.each([true, false])(
        'can begin after the transaction that was open when it was created ended, with nested transactions allowed: %s',
        (allowNestedTransactions) =>
          withPool(async (pool) => {
            await pool.withConnection(async (connection) => {
              const first = connection.transaction({ allowNestedTransactions });
              await insert(first, 1);
              const second = connection.transaction({
                allowNestedTransactions,
              });
              await first.commit();

              await insert(second, 2);
              await second.commit();
            });
            await assertNextTransactionWorks(pool, [1, 2]);
          }),
      );

      it('refuses to commit when one of two nested transactions of a connection at once fails', () =>
        withPool(async (pool) => {
          await assert.rejects(
            pool.withConnection((connection) =>
              connection.withTransaction(
                () =>
                  Promise.allSettled([
                    connection.withTransaction(async (nested) => {
                      await insert(nested, 1);
                      await new Promise((resolve) => setTimeout(resolve, 20));
                    }),
                    connection.withTransaction(async (nested) => {
                      await insert(nested, 2);
                      throw new Error('failed');
                    }),
                  ]),
                { allowNestedTransactions: true, useSavepoints: true },
              ),
            ),
            InvalidOperationError,
          );
          await assertNextTransactionWorks(pool, []);
        }));

      it('can begin after its withTransaction was refused', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await assert.rejects(
            transaction.withTransaction(() => Promise.resolve()),
            /allowNestedTransactions/,
          );

          await transaction.begin();
          await insert(transaction, 1);
          await transaction.commit();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('gives its connection back every time it is refused and rolled back', () =>
        withPool(async (pool) => {
          for (let attempt = 0; attempt < 3; attempt++) {
            const transaction = pool.transaction();
            await assert.rejects(
              transaction.withTransaction(() => Promise.resolve()),
              /allowNestedTransactions/,
            );
            await transaction.rollback();
          }

          await assertNextTransactionWorks(pool, []);
        }));

      it.each(['commit', 'rollback'] as const)(
        'leaves nothing behind when nothing was started, after %s',
        (end) =>
          withPool(async (pool) => {
            const controller = new AbortController();
            const transaction = pool.transaction({
              abort: { signal: controller.signal },
            });
            await transaction[end]();
            controller.abort(new Error('left behind'));

            await assertNextTransactionWorks(pool, []);
          }),
      );

      it('is rolled back when rollback is called while it still begins', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          const beginning = transaction.begin();
          await transaction.rollback();
          await beginning;

          await assertNextTransactionWorks(pool, []);
        }));

      it('gives its connection back when rolled back while its query still runs', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          const running = transaction.execute.query(SQL`SELECT 1`);
          await transaction.rollback().catch(() => {});
          await running;

          await assertNextTransactionWorks(pool, []);
        }));

      it('begins once when begin is called twice at the same time', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await Promise.all([transaction.begin(), transaction.begin()]);

          await insert(transaction, 1);
          await transaction.commit();

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('rolls back queries its handler sent without waiting for them and then failed', () =>
        withPool(async (pool) => {
          const sent: Promise<unknown>[] = [];
          await assert.rejects(
            pool.withTransaction(({ execute }) => {
              for (const id of [1, 2, 3])
                sent.push(
                  execute.command(SQL`INSERT INTO kept_rows VALUES (${id})`),
                );
              return Promise.reject(new Error('failed'));
            }),
            /failed/,
          );
          await Promise.allSettled(sent);

          await assertNextTransactionWorks(pool, []);
        }));

      it('keeps queries its handler sent without waiting for them', () =>
        withPool(async (pool) => {
          await pool.withTransaction(({ execute }) => {
            for (const id of [1, 2, 3])
              void execute.command(SQL`INSERT INTO kept_rows VALUES (${id})`);
            return Promise.resolve();
          });

          await assertNextTransactionWorks(pool, [1, 2, 3]);
        }));

      it('keeps its connection until commit has finished when a rollback is refused meanwhile', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          const inserting = transaction.execute.command(
            SQL`INSERT INTO kept_rows VALUES (${1})`,
          );
          const committing = transaction.commit();
          await assert.rejects(transaction.rollback(), /already completed/);

          await assert.rejects(
            pool.withTransaction(async ({ execute }) => {
              await execute.command(SQL`INSERT INTO kept_rows VALUES (${2})`);
              throw new Error('failed');
            }),
          );
          await Promise.all([inserting, committing]);

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('leaves nothing behind for the next one when its withTransaction was refused', () =>
        withPool(async (pool) => {
          const controller = new AbortController();
          const transaction = pool.transaction({
            abort: { signal: controller.signal },
          });
          await assert.rejects(
            transaction.withTransaction(() => Promise.resolve()),
            /allowNestedTransactions/,
          );
          await transaction.rollback();
          controller.abort(new Error('left behind'));

          await assertNextTransactionWorks(pool, []);
        }));

      it('includes a query made before begin has finished', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await Promise.all([transaction.begin(), insert(transaction, 1)]);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('keeps a query made right before commit', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          await transaction.begin();
          await Promise.all([insert(transaction, 1), transaction.commit()]);

          await assertNextTransactionWorks(pool, [1]);
        }));

      it.each(['commit', 'rollback'] as const)(
        'refuses a query made before %s has finished',
        (end) =>
          withPool(async (pool) => {
            const transaction = pool.transaction();
            await transaction.begin();
            const [, late] = await Promise.allSettled([
              transaction[end](),
              insert(transaction, 1),
            ]);

            assert.strictEqual(late.status, 'rejected');
            await assertNextTransactionWorks(pool, []);
          }),
      );

      it.each(['commit', 'rollback'] as const)(
        'refuses withTransaction after %s, also when it has not finished yet',
        (end) =>
          withPool(async (pool) => {
            const transaction = pool.transaction({
              allowNestedTransactions: true,
            });
            let hasRun = false;
            const runNested = () =>
              transaction.withTransaction(() => {
                hasRun = true;
                return Promise.resolve();
              });
            await transaction.begin();
            const [, early] = await Promise.allSettled([
              transaction[end](),
              runNested(),
            ]);

            assert.strictEqual(early.status, 'rejected');
            await assert.rejects(runNested(), InvalidOperationError);
            assert.strictEqual(hasRun, false);
            await assertNextTransactionWorks(pool, []);
          }),
      );

      it('is over when it is committed inside its own withTransaction', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const outcome = await transaction
            .withTransaction(async (nested) => {
              await insert(nested, 1);
              await transaction.commit();
            })
            .then(String, String);

          assert.match(outcome, /already completed/);
          await assert.rejects(transaction.begin(), InvalidOperationError);

          await assertNextTransactionWorks(pool, [1]);
        }));

      it('gives withTransaction a transaction that is over when it ends', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction({
            allowNestedTransactions: true,
          });
          const given = await transaction.withTransaction((nested) =>
            Promise.resolve({ result: nested, success: true }),
          );

          await assert.rejects(insert(given, 1), InvalidOperationError);
          await transaction.rollback();
          await assertNextTransactionWorks(pool, []);
        }));

      it('gives its connection back when it was aborted before begin', () =>
        withPool(async (pool) => {
          const controller = new AbortController();
          const transaction = pool.transaction({
            abort: { signal: controller.signal },
          });
          controller.abort(new Error('stopped'));
          await assert.rejects(transaction.begin(), /stopped/);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));

      it('begins only after a rollback called before it has finished', () =>
        withPool(async (pool) => {
          const transaction = pool.transaction();
          const [, begun] = await Promise.allSettled([
            transaction.rollback(),
            transaction.begin(),
          ]);
          if (begun.status === 'fulfilled') await transaction.commit();

          await assertNextTransactionWorks(pool, []);
        }));

      it('gives its connection back when it is aborted during a nested transaction', () =>
        withPool(async (pool) => {
          const controller = new AbortController();
          const transaction = pool.transaction({
            allowNestedTransactions: true,
            abort: { signal: controller.signal },
          });
          await transaction.begin();
          const nested = transaction.transaction();
          await insert(nested, 1);
          controller.abort(new Error('stopped'));
          await assert.rejects(nested.commit(), /stopped/);
          await transaction.rollback();

          await assertNextTransactionWorks(pool, []);
        }));
    },
  );

  it('a withTransaction refused because another transaction runs works in a new transaction when that one ends', async () => {
    const owner = sqlite3Pool({ fileName: InMemorySQLiteDatabase });
    const pool = sqlite3Pool({ connection: await owner.connection() });
    try {
      const running = pool.transaction();
      await running.begin();
      const waiting = pool.transaction({ allowNestedTransactions: true });
      await assert.rejects(
        waiting.withTransaction(() => Promise.resolve('done')),
        /allowNestedTransactions/,
      );
      await running.commit();

      assert.strictEqual(
        await pool.withTransaction(() => Promise.resolve('done')),
        'done',
      );
    } finally {
      await pool.close();
      await owner.close();
    }
  });

  it('has rolled back an aborted withTransaction when it throws', async () => {
    const pool = sqlite3Pool({ fileName: InMemorySQLiteDatabase });
    const controller = new AbortController();
    const stopped = new Error('stopped');
    try {
      await pool.execute.command(SQL`CREATE TABLE aborted (id INTEGER)`);
      await assert.rejects(
        pool.withTransaction(
          async ({ execute }) => {
            await execute.command(SQL`INSERT INTO aborted VALUES (1)`);
            controller.abort(stopped);
            await new Promise((resolve) => setTimeout(resolve, 10));
          },
          { abort: { signal: controller.signal } },
        ),
        stopped,
      );

      const { rows } = await pool.execute.query(SQL`SELECT id FROM aborted`);
      assert.deepStrictEqual(rows, []);
    } finally {
      await pool.close();
    }
  });

  it('a pool uses allowNestedTransactions of the connection it was given', async () => {
    const connection = sqlite3Connection({
      fileName: InMemorySQLiteDatabase,
      transactionOptions: { allowNestedTransactions: true },
      serializer: JSONSerializer,
    });
    const pool = sqlite3Pool({ connection });
    try {
      const transaction = pool.transaction();
      assert.strictEqual(
        await transaction.withTransaction(() => Promise.resolve('done')),
        'done',
      );
      await transaction.commit();
    } finally {
      await pool.close();
      await connection.close();
    }
  });
});
