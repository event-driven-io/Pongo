import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  DumboError,
  InvalidOperationError,
  JSONSerializer,
  SQL,
} from '../../../core';
import { duckdbPool, type DuckDBPool } from '../pool/pool';
import {
  duckdbConnection,
  type DuckDBClient,
  type DuckDBConnection,
} from './connection';

const withDeadline = { timeout: 30000 };

const databases = [
  { testName: 'in-memory', file: undefined },
  { testName: 'file', file: 'test.duckdb' },
];

const createTable = (pool: DuckDBPool) =>
  pool.execute.command(
    SQL`CREATE TABLE t (id BIGINT PRIMARY KEY, name VARCHAR)`,
  );

const readRows = async (pool: DuckDBPool) =>
  (await pool.execute.query(SQL`SELECT id, name FROM t ORDER BY id`)).rows;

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

const assertUsesConnection = async (
  pool: DuckDBPool,
  connection: DuckDBConnection,
) => {
  const client = await connection.open();
  await client.run('CREATE TEMP TABLE marker (id INTEGER)');
  const { rows } = await pool.execute.query(
    SQL`SELECT count(*) AS count FROM marker`,
  );
  assert.deepStrictEqual(rows, [{ count: 0n }]);
};

const wrappingSerializer: JSONSerializer = {
  serialize: (value) => JSONSerializer.serialize({ read: value }),
  deserialize: <T>(payload: string) => JSONSerializer.deserialize<T>(payload),
};

const isReadOnlyRefusal = (error: unknown) =>
  DumboError.isInstanceOf(error) && /read-only mode/.test(error.message);

describe('DuckDB connections', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  describe.each(databases)('duckdbPool with $testName database', ({ file }) => {
    let pool: DuckDBPool;

    beforeEach(() => {
      pool = duckdbPool({
        fileName: file ? path.join(directory, file) : ':memory:',
      });
    });

    afterEach(() => pool.close());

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
      'a connection command writes a row and reports its rowCount',
      withDeadline,
      async () => {
        await createTable(pool);

        const result = await pool.withConnection((connection) =>
          connection.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`),
        );

        assert.strictEqual(result.rowCount, 1);
        assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
      },
    );

    it(
      'a pool query reads rows with values as parameters and BIGINT as bigint',
      withDeadline,
      async () => {
        await createTable(pool);
        await pool.execute.command(
          SQL`INSERT INTO t VALUES (1, 'a'), (2, 'b')`,
        );

        const result = await pool.execute.query(
          SQL`SELECT id, name FROM t WHERE name = ${'a'} AND id = ${1n}`,
        );

        assert.deepStrictEqual(result.rows, [{ id: 1n, name: 'a' }]);
      },
    );

    it(
      'a pool command writes a row and reports its rowCount',
      withDeadline,
      async () => {
        await createTable(pool);

        const result = await pool.execute.command(
          SQL`INSERT INTO t VALUES (${1n}, ${'a'})`,
        );

        assert.strictEqual(result.rowCount, 1);
        assert.deepStrictEqual(await readRows(pool), [{ id: 1n, name: 'a' }]);
      },
    );
  });

  describe.each(databases)(
    'duckdbPool on a supplied client with $testName database',
    ({ file }) => {
      let instance: DuckDBInstance;
      let client: DuckDBClient;

      const clientIds = async () =>
        (await client.runAndReadAll('SELECT id FROM ids ORDER BY id'))
          .getRowObjectsJS()
          .map(({ id }) => id);

      beforeEach(async () => {
        instance = await DuckDBInstance.create(
          file ? path.join(directory, file) : ':memory:',
        );
        client = await instance.connect();
        await client.run('CREATE TABLE ids (id INTEGER)');
      });

      afterEach(() => {
        client.closeSync();
        instance.closeSync();
      });

      it('connects using client', withDeadline, async () => {
        const pool = duckdbPool({ client });
        const connection = await pool.connection();

        try {
          await connection.execute.command(SQL`INSERT INTO ids VALUES (1)`);
          assert.strictEqual(await connection.open(), client);
        } finally {
          await connection.close();
          await pool.close();
        }

        assert.deepStrictEqual(await clientIds(), [1]);
      });

      it(
        'does not close a supplied client when the pool closes',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });
          const connection = await pool.connection();
          await connection.execute.query(SQL`SELECT 1`);
          await connection.close();

          await pool.execute.command(SQL`INSERT INTO ids VALUES (1)`);
          await pool.close({ force: true });

          await client.run('INSERT INTO ids VALUES (2)');
          assert.deepStrictEqual(await clientIds(), [1, 2]);
        },
      );

      it(
        'writes in the transaction the client has already begun',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });

          await client.run('BEGIN');
          await pool.execute.command(SQL`INSERT INTO ids VALUES (1)`);
          await client.run('ROLLBACK');

          assert.deepStrictEqual(await clientIds(), []);
          await pool.close();
        },
      );

      it(
        'a pool command inside the transaction callback rolls back with it',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });

          await assert.rejects(
            pool.withTransaction(async ({ execute }) => {
              await execute.command(SQL`INSERT INTO ids VALUES (1)`);
              await pool.execute.command(SQL`INSERT INTO ids VALUES (2)`);
              throw new Error('handler failed');
            }),
            /handler failed/,
          );

          assert.deepStrictEqual(await clientIds(), []);
          await pool.close();
        },
      );

      it(
        'refuses a second transaction and keeps the running one',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });

          await pool.withTransaction(async ({ execute }) => {
            await execute.command(SQL`INSERT INTO ids VALUES (1)`);
            await assert.rejects(
              pool.withTransaction(() => Promise.resolve()),
              /allowNestedTransactions/,
            );
            await execute.command(SQL`INSERT INTO ids VALUES (2)`);
          });

          assert.deepStrictEqual(await clientIds(), [1, 2]);
          await pool.close();
        },
      );

      it(
        'applies the pool transaction options to a supplied client',
        withDeadline,
        async () => {
          const pool = duckdbPool({
            client,
            transactionOptions: { allowNestedTransactions: true },
          });

          await pool.withTransaction((transaction) =>
            transaction.withTransaction(({ execute }) =>
              execute.command(SQL`INSERT INTO ids VALUES (1)`),
            ),
          );

          assert.deepStrictEqual(await clientIds(), [1]);
          await pool.close();
        },
      );

      it(
        'refuses to start a transaction inside one the client has already begun, and keeps that one',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });

          await client.run('BEGIN');
          await client.run('INSERT INTO ids VALUES (1)');
          await assert.rejects(
            pool.withTransaction(({ execute }) =>
              execute.command(SQL`INSERT INTO ids VALUES (2)`),
            ),
            InvalidOperationError,
          );
          await assert.rejects(
            pool.transaction().begin(),
            InvalidOperationError,
          );
          await client.run('COMMIT');
          assert.deepStrictEqual(await clientIds(), [1]);

          await pool.withTransaction(({ execute }) =>
            execute.command(SQL`INSERT INTO ids VALUES (3)`),
          );
          assert.deepStrictEqual(await clientIds(), [1, 3]);
          await pool.close();
        },
      );

      it(
        'refuses a transaction while another pool on the same client runs one, and keeps the running one',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });
          const otherPool = duckdbPool({ client });

          await pool.withTransaction(async ({ execute }) => {
            await execute.command(SQL`INSERT INTO ids VALUES (1)`);
            await assert.rejects(
              otherPool.withTransaction(() => Promise.resolve()),
              InvalidOperationError,
            );
            await execute.command(SQL`INSERT INTO ids VALUES (2)`);
          });

          assert.deepStrictEqual(await clientIds(), [1, 2]);
          await otherPool.close();
          await pool.close();
        },
      );

      it(
        'ending a transaction whose begin was refused leaves the running one alone',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });
          const running = pool.transaction();
          const refused = pool.transaction();
          await running.begin();
          await running.execute.command(SQL`INSERT INTO ids VALUES (1)`);

          await assert.rejects(refused.begin(), /allowNestedTransactions/);
          await assert.rejects(refused.commit(), InvalidOperationError);
          await refused.rollback();

          await running.execute.command(SQL`INSERT INTO ids VALUES (2)`);
          await running.commit();
          assert.deepStrictEqual(await clientIds(), [1, 2]);

          await refused.begin();
          await assert.rejects(
            pool.withTransaction(() => Promise.resolve()),
            /allowNestedTransactions/,
          );
          await refused.rollback();
          await pool.close();
        },
      );

      it(
        'refuses to use a transaction that has ended',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client });
          const transaction = pool.transaction();
          await transaction.begin();
          await transaction.rollback();

          await assert.rejects(
            transaction.execute.command(SQL`INSERT INTO ids VALUES (1)`),
            InvalidOperationError,
          );
          await assert.rejects(transaction.begin(), InvalidOperationError);

          assert.deepStrictEqual(await clientIds(), []);
          await pool.close();
        },
      );

      it(
        'reads and writes JSON with the serializer given next to the client',
        withDeadline,
        async () => {
          const pool = duckdbPool({ client, serializer: wrappingSerializer });

          const { rows } = await pool.execute.query(
            SQL`SELECT ${{ id: 1 }}::JSON AS value`,
          );

          assert.deepStrictEqual(rows, [{ value: { read: { id: 1 } } }]);
          await pool.close();
        },
      );
    },
  );

  describe.each(databases)(
    'duckdbPool on an ambient connection with $testName database',
    ({ file }) => {
      let ambientPool: DuckDBPool;

      const databaseName = () =>
        file ? path.join(directory, file) : ':memory:';

      beforeEach(() => {
        ambientPool = duckdbPool({ fileName: databaseName() });
      });

      afterEach(() => ambientPool.close());

      it(
        'connects using connected ambient connected connection from pool',
        withDeadline,
        async () => {
          const ambientConnection = await ambientPool.connection();
          await ambientConnection.open();
          const pool = duckdbPool({ connection: ambientConnection });

          try {
            await assertUsesConnection(pool, ambientConnection);
          } finally {
            await pool.close();
            await ambientConnection.close();
          }
        },
      );

      it(
        'connects using connected ambient connected connection and using transaction on pool',
        withDeadline,
        async () => {
          const instance = await DuckDBInstance.fromCache(databaseName());
          const ambientConnection = duckdbConnection({
            connect: () => instance.connect(),
            serializer: JSONSerializer,
          });
          await ambientConnection.open();

          try {
            const pool = duckdbPool({ connection: ambientConnection });
            try {
              await pool.withTransaction(async (tx) => {
                await tx.execute.query(SQL`SELECT 1`);
              });
            } finally {
              await pool.close();
            }

            await ambientConnection.withTransaction(async (tx) => {
              await tx.execute.query(SQL`SELECT 1`);
            });
          } finally {
            await ambientConnection.close();
            instance.closeSync();
          }
        },
      );

      it(
        'withConnection on ambient pool does not close the ambient connection',
        withDeadline,
        async () => {
          const ambientConnection = await ambientPool.connection();
          const pool = duckdbPool({ connection: ambientConnection });

          try {
            await pool.withConnection((connection) =>
              connection.execute.query(SQL`SELECT 1`),
            );
            await pool.close({ force: true });

            await ambientConnection.execute.query(SQL`SELECT 1`);
          } finally {
            await ambientConnection.close();
          }
        },
      );

      it(
        'connects using connected ambient not-connected connection',
        withDeadline,
        async () => {
          const instance = await DuckDBInstance.fromCache(databaseName());
          const ambientConnection = duckdbConnection({
            connect: () => instance.connect(),
            serializer: JSONSerializer,
          });
          const pool = duckdbPool({ connection: ambientConnection });

          try {
            await pool.execute.command(
              SQL`CREATE TEMP TABLE opened_by_pool (id INTEGER)`,
            );

            const { rows } = await ambientConnection.execute.query(
              SQL`SELECT count(*) AS count FROM opened_by_pool`,
            );
            assert.deepStrictEqual(rows, [{ count: 0n }]);
          } finally {
            await pool.close();
            await ambientConnection.close();
            instance.closeSync();
          }
        },
      );

      it(
        'connects using ambient connected connection with transaction',
        withDeadline,
        async () => {
          await createTable(ambientPool);
          const ambientConnection = await ambientPool.connection();

          try {
            await assert.rejects(
              ambientConnection.withTransaction(async () => {
                const pool = duckdbPool({ connection: ambientConnection });
                await pool.execute.command(SQL`INSERT INTO t VALUES (1, 'a')`);
                await pool.close();
                throw new Error('handler failed');
              }),
              /handler failed/,
            );
          } finally {
            await ambientConnection.close();
          }

          assert.deepStrictEqual(await readRows(ambientPool), []);
        },
      );

      it(
        'connects using ambient not-connected connection with transaction',
        withDeadline,
        async () => {
          const instance = await DuckDBInstance.fromCache(databaseName());
          const ambientConnection = duckdbConnection({
            connect: () => instance.connect(),
            serializer: JSONSerializer,
          });

          try {
            await assert.rejects(
              ambientConnection.withTransaction(async () => {
                const pool = duckdbPool({ connection: ambientConnection });
                await pool.execute.command(SQL`CREATE TABLE created (id INT)`);
                await pool.close();
                throw new Error('handler failed');
              }),
              /handler failed/,
            );

            await assert.rejects(
              ambientConnection.execute.query(SQL`SELECT * FROM created`),
              /created/,
            );
          } finally {
            await ambientConnection.close();
            instance.closeSync();
          }
        },
      );

      it(
        'closing a connection taken from the pool leaves the supplied connection open',
        withDeadline,
        async () => {
          const instance = await DuckDBInstance.fromCache(databaseName());
          const ambientConnection = duckdbConnection({
            connect: () => instance.connect(),
            serializer: JSONSerializer,
          });
          const pool = duckdbPool({ connection: ambientConnection });

          try {
            const connection = await pool.connection();
            await connection.execute.query(SQL`SELECT 1`);
            await connection.close();

            await pool.execute.query(SQL`SELECT 1`);
            await ambientConnection.execute.query(SQL`SELECT 1`);
          } finally {
            await pool.close();
            await ambientConnection.close();
            instance.closeSync();
          }
        },
      );

      it(
        'connects using ambient connection in withConnection scope',
        withDeadline,
        () =>
          ambientPool.withConnection(async (ambientConnection) => {
            const pool = duckdbPool({ connection: ambientConnection });
            await assertUsesConnection(pool, ambientConnection);
            await pool.close();
          }),
      );

      it(
        'connects using ambient connection in withConnection and withTransaction scope',
        withDeadline,
        () =>
          ambientPool.withConnection((ambientConnection) =>
            ambientConnection.withTransaction<void>(async () => {
              const pool = duckdbPool({ connection: ambientConnection });
              await assertUsesConnection(pool, ambientConnection);
              await pool.close();
            }),
          ),
      );
    },
  );

  describe('duckdbPool with read-only file database', () => {
    let pool: DuckDBPool;

    beforeEach(async () => {
      const fileName = path.join(directory, 'test.duckdb');
      await createTableWithRow(fileName);
      pool = duckdbPool({ fileName, readonly: true });
    });

    afterEach(() => pool.close());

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
  });
});
