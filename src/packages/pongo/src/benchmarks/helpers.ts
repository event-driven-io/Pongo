import 'dotenv/config';

import { writeFileSync } from 'node:fs';
import {
  formatQueryPlan,
  JSONSerializer,
  type SQL,
  type SQLQueryPlan,
} from '@event-driven-io/dumbo';
import { isPostgreSQLQueryPlan } from '@event-driven-io/dumbo/postgresql';
import { InMemorySQLiteDatabase } from '@event-driven-io/dumbo/sqlite3';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { run } from 'mitata';
import {
  pongoClient,
  PongoError,
  type PongoClient,
  type PongoCollection,
  type PongoCollectionSQLBuilder,
  type PongoDocument,
} from '../core';
import { postgresSQLBuilder } from '../storage/postgresql/core';
import { pgDriver } from '../storage/postgresql/pg';
import { sqliteSQLBuilder } from '../storage/sqlite/core';
import { sqlite3Driver } from '../storage/sqlite/sqlite3';

export type BenchmarkDriver = 'postgresql' | 'sqlite';

export type BenchmarkDatabase = {
  driver: BenchmarkDriver;
  label: string;
  client: PongoClient;
  sqlBuilderFor: <T extends PongoDocument>(
    collection: PongoCollection<T>,
  ) => PongoCollectionSQLBuilder;
  explainQuery: (query: SQL) => Promise<SQLQueryPlan>;
  close: () => Promise<void>;
};

const isBenchmarkDriver = (value: string): value is BenchmarkDriver =>
  value === 'postgresql' || value === 'sqlite';

export const parseBenchmarkDrivers = (
  defaults: readonly BenchmarkDriver[] = ['postgresql', 'sqlite'],
): BenchmarkDriver[] => {
  const arg = process.argv.find((item) => item.startsWith('--drivers='));
  const raw = arg?.slice('--drivers='.length) ?? process.env.BENCHMARK_DRIVERS;

  if (!raw) return [...defaults];

  const drivers = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(isBenchmarkDriver);

  if (drivers.length === 0)
    throw new PongoError(
      `Unsupported BENCHMARK_DRIVERS="${raw}". Expected comma-separated values from: postgresql, sqlite.`,
    );

  return drivers;
};

export const createBenchmarkDatabase = async (
  driver: BenchmarkDriver,
): Promise<BenchmarkDatabase> => {
  if (driver === 'postgresql') {
    let container: StartedPostgreSqlContainer | undefined;

    if (!process.env.BENCHMARK_POSTGRESQL_CONNECTION_STRING)
      container = await new PostgreSqlContainer('postgres:18.0').start();

    const connectionString =
      process.env.BENCHMARK_POSTGRESQL_CONNECTION_STRING ??
      container!.getConnectionUri();

    const client = pongoClient({ driver: pgDriver, connectionString });

    return {
      driver,
      label: 'PG',
      client,
      sqlBuilderFor: (collection) =>
        postgresSQLBuilder(collection.schema.component, JSONSerializer),
      explainQuery: (query) =>
        client.db().sql.explain(query, {
          analyze: true,
          buffers: true,
        }),
      close: async () => {
        await client.close();
        if (container) await container.stop();
      },
    };
  }

  const client = pongoClient({
    driver: sqlite3Driver,
    connectionString: InMemorySQLiteDatabase,
  });

  return {
    driver,
    label: 'SQLite',
    client,
    sqlBuilderFor: (collection) =>
      sqliteSQLBuilder(collection.schema.component, JSONSerializer),
    explainQuery: (query) => client.db().sql.explain(query),
    close: () => client.close(),
  };
};

export const printQueryPlanTable = (
  heading: string,
  entries: ReadonlyArray<{ name: string; plan: SQLQueryPlan }>,
) => {
  const nameWidth = Math.max(...entries.map((entry) => entry.name.length));
  console.log(`\n${heading}`);

  for (const { name, plan } of entries) {
    const metrics: string[] = [];
    if (isPostgreSQLQueryPlan(plan)) {
      if (plan.executionTimeMS !== undefined)
        metrics.push(`${plan.executionTimeMS.toFixed(2).padStart(8)} ms`);
      if (plan.buffers !== undefined)
        metrics.push(
          `${plan.buffers.total.toLocaleString().padStart(8)} buffers`,
        );
    }

    const metricsColumn = metrics.length > 0 ? `  ${metrics.join('  ')}` : '';
    console.log(
      `  ${name.padEnd(nameWidth)}${metricsColumn}  ${formatQueryPlan(plan)}`,
    );
  }
};

export const runBenchmarks = async () => {
  const results = await run();

  const rows = results.benchmarks.flatMap((trial) =>
    trial.runs
      .filter((r) => r.stats !== undefined)
      .map((r) => ({
        name: r.name,
        opsPerSec: 1e9 / r.stats.avg,
      })),
  );

  const nameWidth = Math.max(...rows.map((r) => r.name.length));
  console.log('\nops/sec');
  console.log('-'.repeat(nameWidth + 20));
  for (const { name, opsPerSec } of rows)
    console.log(
      `${name.padEnd(nameWidth)}  ${Math.round(opsPerSec).toLocaleString().padStart(12)} ops/sec`,
    );

  const resultsFile = process.env.BENCHMARK_RESULTS_FILE;
  if (resultsFile) writeFileSync(resultsFile, JSON.stringify(rows, null, 2));
};
