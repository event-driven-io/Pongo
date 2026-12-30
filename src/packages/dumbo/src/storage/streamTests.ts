import assert from 'node:assert';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { DumboError, SQL, type AnyConnection } from '../core';
import type { ConnectionPool } from '../core';

type Item = { id: number; name: string };

const itemCount = 2500;

export const streamTests = <ConnectionType extends AnyConnection>(options: {
  open: () => Promise<{
    pool: ConnectionPool<ConnectionType>;
    close: () => Promise<void>;
  }>;
}) =>
  describe('stream', () => {
    let pool: ConnectionPool<ConnectionType>;
    let close: () => Promise<void>;

    const allItems = SQL`SELECT id, name FROM stream_items ORDER BY id`;

    const read = async (
      batches: AsyncIterable<Item[]>,
    ): Promise<{ ids: number[]; batchCount: number }> => {
      const ids: number[] = [];
      let batchCount = 0;
      for await (const rows of batches) {
        batchCount++;
        ids.push(...rows.map(({ id }) => id));
      }
      return { ids, batchCount };
    };

    const everyId = Array.from({ length: itemCount }, (_, index) => index + 1);

    beforeAll(async () => {
      ({ pool, close } = await options.open());
      await pool.execute.batchCommand([
        SQL`CREATE TABLE stream_items (id INTEGER, name TEXT)`,
        SQL`INSERT INTO stream_items
            WITH RECURSIVE numbers(n) AS (
              SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${SQL.plain(String(itemCount))}
            )
            SELECT n, 'item-' || n FROM numbers`,
        SQL`CREATE TABLE stream_copies (id INTEGER)`,
      ]);
    });

    afterAll(() => close());

    it('gives every row once, in order, in several batches', async () => {
      const { ids, batchCount } = await read(
        pool.execute.stream<Item>(allItems),
      );

      assert.deepStrictEqual(ids, everyId);
      assert.ok(batchCount > 1);
    });

    it('gives the same rows as query, with parameters and mapping', async () => {
      const sql = SQL`SELECT id, name FROM stream_items WHERE id > ${2400} ORDER BY id`;
      const mapping = { name: (value: unknown) => `mapped ${String(value)}` };

      const streamed: Item[] = [];
      for await (const rows of pool.execute.stream<Item>(sql, { mapping }))
        streamed.push(...rows);

      assert.strictEqual(streamed[0]!.name, 'mapped item-2401');
      assert.deepStrictEqual(
        streamed,
        (await pool.execute.query<Item>(sql, { mapping })).rows,
      );
    });

    it('gives no batches when nothing matches', async () => {
      const { batchCount } = await read(
        pool.execute.stream<Item>(
          SQL`SELECT id, name FROM stream_items WHERE id < 0`,
        ),
      );

      assert.strictEqual(batchCount, 0);
    });

    it('gives the rows of the last statement, like query, when one SQL holds several', async () => {
      const streamed = await read(
        pool.execute.stream<Item>(
          SQL`SELECT 'a;b' AS name; SELECT id, name FROM stream_items WHERE id > 2499 ORDER BY id`,
        ),
      );
      const queried = await pool.execute.query<Item>(
        SQL`SELECT 'c;d' AS name; SELECT id, name FROM stream_items WHERE id > 2499 ORDER BY id`,
      );

      assert.deepStrictEqual(streamed.ids, [2500]);
      assert.deepStrictEqual(queried.rows, [{ id: 2500, name: 'item-2500' }]);
    });

    it('runs every statement of a command that holds several', async () => {
      await pool.execute.command(
        SQL`INSERT INTO stream_copies VALUES (-3); INSERT INTO stream_copies VALUES (-2)`,
      );

      const { rows } = await pool.execute.query(
        SQL`SELECT id FROM stream_copies WHERE id IN (-3, -2) ORDER BY id`,
      );
      assert.deepStrictEqual(rows, [{ id: -3 }, { id: -2 }]);
    });

    it('frees the connection when the loop stops early or throws', async () => {
      for (let i = 0; i < 20; i++) {
        for await (const rows of pool.execute.stream<Item>(allItems)) {
          assert.strictEqual(rows[0]!.id, 1);
          break;
        }
        await assert.rejects(async () => {
          for await (const _ of pool.execute.stream<Item>(allItems))
            assert.fail('stopped by the caller');
        }, /stopped by the caller/);
      }

      const { rows } = await pool.execute.query(SQL`SELECT 1 AS one`);
      assert.deepStrictEqual(rows, [{ one: 1 }]);
    });

    it('lets the loop run other statements on the pool', async () => {
      const seen: number[] = [];
      for await (const rows of pool.execute.stream<Item>(allItems)) {
        const { rows: found } = await pool.execute.query<Item>(
          SQL`SELECT id FROM stream_items WHERE id = ${rows[0]!.id}`,
        );
        seen.push(found[0]!.id);
      }

      assert.strictEqual(seen[0], 1);
      assert.ok(seen.length > 1);
    });

    it('lets the loop write in the transaction that streams, and sees its uncommitted rows', async () => {
      const lastId = itemCount + 1;
      await pool.withTransaction(async ({ execute }) => {
        await execute.command(
          SQL`INSERT INTO stream_items VALUES (${lastId}, 'uncommitted')`,
        );
        for await (const rows of execute.stream<Item>(allItems))
          await execute.command(
            SQL`INSERT INTO stream_copies VALUES (${rows.at(-1)!.id})`,
          );
        await execute.command(
          SQL`DELETE FROM stream_items WHERE id = ${lastId}`,
        );
      });

      const { rows } = await pool.execute.query<{ id: number }>(
        SQL`SELECT max(id) AS id FROM stream_copies`,
      );
      assert.deepStrictEqual(rows, [{ id: lastId }]);
    });

    it('sees uncommitted rows in a transaction the caller begins and commits', async () => {
      const lastId = itemCount + 1;
      const transaction = pool.transaction();
      await transaction.begin();
      await transaction.execute.command(
        SQL`INSERT INTO stream_items VALUES (${lastId}, 'uncommitted')`,
      );
      const { ids } = await read(transaction.execute.stream<Item>(allItems));
      await transaction.execute.command(
        SQL`DELETE FROM stream_items WHERE id = ${lastId}`,
      );
      await transaction.commit();

      assert.deepStrictEqual(ids, [...everyId, lastId]);
    });

    it('reads two streams at once in a transaction and on a connection', async () => {
      const readTwice = (execute: ConnectionType['execute']) =>
        Promise.all([
          read(execute.stream<Item>(allItems)),
          read(execute.stream<Item>(allItems)),
        ]);

      const results = [
        ...(await pool.withTransaction(({ execute }) => readTwice(execute))),
        ...(await pool.withConnection(({ execute }) => readTwice(execute))),
      ];

      for (const { ids } of results) assert.deepStrictEqual(ids, everyId);
    });

    it('keeps what the loop wrote on a connection when a later stream fails', async () => {
      await pool.withConnection(async ({ execute }) => {
        await assert.rejects(async () => {
          for await (const _ of execute.stream<Item>(allItems)) {
            await execute.command(SQL`INSERT INTO stream_copies VALUES (-1)`);
            await read(execute.stream<Item>(SQL`SELECT id FROM missing_table`));
          }
        });
      });

      const { rows } = await pool.execute.query<{ id: number }>(
        SQL`SELECT id FROM stream_copies WHERE id = -1`,
      );
      assert.deepStrictEqual(rows, [{ id: -1 }]);
    });

    it('rejects with a Dumbo error for a wrong query and keeps the pool usable', async () => {
      await assert.rejects(
        read(pool.execute.stream<Item>(SQL`SELECT id FROM missing_table`)),
        (error) => DumboError.isInstanceOf(error),
      );

      const { rows } = await pool.execute.query(SQL`SELECT 1 AS one`);
      assert.deepStrictEqual(rows, [{ one: 1 }]);
    });

    it('stops between batches when the caller aborts', async () => {
      const controller = new AbortController();
      let batchCount = 0;

      await assert.rejects(async () => {
        for await (const _ of pool.execute.stream<Item>(allItems, {
          abort: { signal: controller.signal },
        })) {
          batchCount++;
          controller.abort(new Error('enough rows'));
        }
      }, /enough rows/);

      assert.strictEqual(batchCount, 1);
    });
  });
