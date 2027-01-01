import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { SQL } from '../../../../core';
import { sqlite3Pool } from '..';

const insert = (id: number) => SQL`INSERT INTO t (id) VALUES (${id})`;

describe.each(['file', 'memory'] as const)(
  'parallel writes on a %s database',
  { timeout: 5_000 },
  (kind) => {
    let directory: string;
    let pool: ReturnType<typeof sqlite3Pool>;

    const ids = async () =>
      (
        await pool.execute.query<{ id: number }>(
          SQL`SELECT id FROM t ORDER BY id`,
        )
      ).rows.map(({ id }) => id);

    beforeEach(async () => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-queue-'));
      const options = {
        fileName:
          kind === 'file' ? path.join(directory, 'test.db') : ':memory:',
        maxTaskIdleTime: 1_000,
      };
      pool = sqlite3Pool(options);
      await pool.execute.command(SQL`CREATE TABLE t (id INTEGER)`);
    });

    afterEach(async () => {
      await pool.close({ force: true });
      fs.rmSync(directory, { recursive: true, force: true });
    });

    it('a pool transaction begins only after the one before it has ended', async () => {
      const first = pool.transaction();
      const second = pool.transaction();
      await first.begin();
      const begun = second.begin();
      await first.execute.command(insert(1));
      await first.rollback();
      await begun;
      await second.execute.command(insert(2));
      await second.commit();

      assert.deepStrictEqual(await ids(), [2]);
    });

    it('a write on the pool is kept when a pool transaction running at the same time rolls back', async () => {
      const transaction = pool.transaction();
      await transaction.begin();
      const write = pool.execute.command(insert(1));
      await transaction.execute.command(insert(2));
      await transaction.rollback();
      await write;

      assert.deepStrictEqual(await ids(), [1]);
    });

    it('a write on one connection is kept when a transaction on another rolls back', async () => {
      const first = await pool.connection();
      const second = await pool.connection();
      const transaction = first.transaction();
      await transaction.begin();
      const write = second.execute.command(insert(1));
      await transaction.execute.command(insert(2));
      await transaction.rollback();
      await write;

      assert.deepStrictEqual(await ids(), [1]);
      await first.close();
      await second.close();
    });

    it('a write on a connection is part of the transaction open on it', async () => {
      const connection = await pool.connection();
      const transaction = connection.transaction();
      await transaction.begin();
      await connection.execute.command(insert(1));
      await transaction.rollback();

      assert.deepStrictEqual(await ids(), []);
      await connection.close();
    });

    it('a second transaction on a connection is refused while the first one runs', async () => {
      const connection = await pool.connection();
      const first = connection.transaction();
      const second = connection.transaction();
      await first.begin();
      await assert.rejects(second.begin(), /allowNestedTransactions/);
      await first.execute.command(insert(1));
      await first.commit();

      assert.deepStrictEqual(await ids(), [1]);
      await connection.close();
    });

    it('open connections that do nothing let others write', async () => {
      const first = await pool.connection();
      const second = await pool.connection();
      await first.execute.command(insert(1));
      await second.execute.command(insert(2));
      await pool.withTransaction(({ execute }) => execute.command(insert(3)));

      assert.deepStrictEqual(await ids(), [1, 2, 3]);
      await first.close();
      await second.close();
    });

    it('a write waiting for a transaction that never ends fails instead of hanging', async () => {
      const transaction = pool.transaction();
      await transaction.begin();

      await assert.rejects(
        pool.execute.command(insert(1)),
        /maximum waiting time/,
      );

      await transaction.rollback();
      assert.deepStrictEqual(await ids(), []);
    });
  },
);
