import { DuckDBTimestampTZValue } from '@duckdb/node-api';
import fs from 'fs';
import { bench, group, run, summary } from 'mitata';
import os from 'os';
import path from 'path';
import { SQL } from '../core';
import { duckdbPool } from '../duckdb';
import { reportBenchmarkResults } from './results';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-bench-'));

const pool = duckdbPool({
  fileName: path.join(directory, 'bench.duckdb'),
  transactionOptions: { allowNestedTransactions: true },
});

const setup = async () => {
  await pool.execute.batchCommand([
    SQL`CREATE TABLE bench_streams (
      stream_id TEXT PRIMARY KEY,
      stream_position INTEGER NOT NULL DEFAULT 0
    )`,
    SQL`CREATE SEQUENCE bench_messages_id_seq`,
    SQL`CREATE TABLE bench_messages (
      id INTEGER PRIMARY KEY DEFAULT nextval('bench_messages_id_seq'),
      stream_id TEXT NOT NULL,
      stream_position INTEGER NOT NULL,
      data TEXT NOT NULL
    )`,
    SQL`CREATE TABLE bench_rows (id INTEGER, name TEXT, created TIMESTAMPTZ)`,
    SQL`CREATE TABLE bench_reads AS
      SELECT range AS id, 'name-' || range AS name, now() AS created
      FROM range(100000)`,
  ]);
};

const appendWithTransaction = async (streamId: string, data: string) =>
  pool.withTransaction(async (tx) => {
    const streamResult = await tx.execute.command<{
      stream_position: number;
    }>(
      SQL`INSERT INTO bench_streams (stream_id, stream_position)
        VALUES (${streamId}, 1)
        ON CONFLICT (stream_id) DO UPDATE
          SET stream_position = stream_position + 1
        RETURNING stream_position`,
    );

    const position = streamResult.rows[0]!.stream_position;

    await tx.execute.command<{ id: number }>(
      SQL`INSERT INTO bench_messages (stream_id, stream_position, data)
        VALUES (${streamId}, ${position}, ${data})
        RETURNING id`,
    );
  });

const appendRaw = async (streamId: string, data: string) => {
  const streamResult = await pool.execute.command<{
    stream_position: number;
  }>(
    SQL`INSERT INTO bench_streams (stream_id, stream_position)
      VALUES (${streamId}, 1)
      ON CONFLICT (stream_id) DO UPDATE
        SET stream_position = stream_position + 1
      RETURNING stream_position`,
  );

  const position = streamResult.rows[0]!.stream_position;

  await pool.execute.command<{ id: number }>(
    SQL`INSERT INTO bench_messages (stream_id, stream_position, data)
      VALUES (${streamId}, ${position}, ${data})
      RETURNING id`,
  );
};

const rows = Array.from({ length: 1000 }, (_, id) => ({
  id,
  name: `name-${id}`,
  created: new Date(1_767_322_445_678 + id),
}));

const insertRowByRow = () =>
  pool.withTransaction(async ({ execute }) => {
    for (const { id, name, created } of rows)
      await execute.command(
        SQL`INSERT INTO bench_rows VALUES (${id}, ${name}, ${created})`,
      );
  });

const insertFromArrays = () =>
  pool.execute.command(
    SQL`INSERT INTO bench_rows
      SELECT
        unnest(${rows.map(({ id }) => id)}),
        unnest(${rows.map(({ name }) => name)}),
        unnest(${rows.map(({ created }) => created)})::TIMESTAMPTZ`,
  );

const insertWithAppender = () =>
  pool.withTransaction(async ({ connection }) => {
    const client = await connection.open();
    const appender = await client.createAppender('bench_rows');
    for (const { id, name, created } of rows) {
      appender.appendInteger(id);
      appender.appendVarchar(name);
      appender.appendTimestampTZ(
        new DuckDBTimestampTZValue(BigInt(created.getTime()) * 1000n),
      );
      appender.endRow();
    }
    appender.closeSync();
  });

async function main() {
  await setup();

  await appendWithTransaction('warm-stream', '{"type":"warmup"}');
  await appendRaw('warm-stream-raw', '{"type":"warmup"}');

  let txCounter = 0;
  let rawCounter = 0;

  summary(() => {
    bench('append to new stream (with tx)', async () => {
      await appendWithTransaction(
        `stream-tx-${txCounter++}`,
        '{"type":"created"}',
      );
    });

    bench('append to new stream (raw)', async () => {
      await appendRaw(`stream-raw-${rawCounter++}`, '{"type":"created"}');
    });

    bench('append to existing stream (with tx)', async () => {
      await appendWithTransaction('warm-stream', '{"type":"appended"}');
    });

    bench('append to existing stream (raw)', async () => {
      await appendRaw('warm-stream-raw', '{"type":"appended"}');
    });
  });

  group('sequential throughput', () => {
    bench('1000 sequential appends (with tx)', async () => {
      const batchId = `seq-tx-${Date.now()}`;
      for (let i = 0; i < 1000; i++) {
        await appendWithTransaction(`${batchId}-${i}`, '{"type":"batch"}');
      }
    });

    bench('1000 sequential appends (raw)', async () => {
      const batchId = `seq-raw-${Date.now()}`;
      for (let i = 0; i < 1000; i++) {
        await appendRaw(`${batchId}-${i}`, '{"type":"batch"}');
      }
    });
  });

  group('concurrent throughput (Promise.all)', () => {
    bench('1000 concurrent appends to unique streams (with tx)', async () => {
      const batchId = `conc-tx-${Date.now()}`;
      await Promise.all(
        Array.from({ length: 1000 }, (_, i) =>
          appendWithTransaction(`${batchId}-${i}`, '{"type":"concurrent"}'),
        ),
      );
    });

    bench('1000 concurrent appends to unique streams (raw)', async () => {
      const batchId = `conc-raw-${Date.now()}`;
      await Promise.all(
        Array.from({ length: 1000 }, (_, i) =>
          appendRaw(`${batchId}-${i}`, '{"type":"concurrent"}'),
        ),
      );
    });
  });

  group('loading 1000 rows', () => {
    bench('1000 rows, one INSERT per row in one tx', insertRowByRow);
    bench('1000 rows, one INSERT from arrays', insertFromArrays);
    bench('1000 rows, native appender', insertWithAppender);
  });

  group('reading', () => {
    bench('point lookup by primary key', () =>
      pool.execute.query(
        SQL`SELECT * FROM bench_streams WHERE stream_id = ${'warm-stream'}`,
      ),
    );

    bench('aggregate over 100000 rows', () =>
      pool.execute.query(
        SQL`SELECT count(*), max(created) FROM bench_reads WHERE id % 7 = 0`,
      ),
    );

    bench('10000 rows read into objects', () =>
      pool.execute.query(SQL`SELECT * FROM bench_reads LIMIT 10000`),
    );
  });

  reportBenchmarkResults(await run());
}

try {
  await main();
} finally {
  await pool.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
