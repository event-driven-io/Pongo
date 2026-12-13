import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkOutBase } from './baseCheckout.ts';
import {
  compareRounds,
  formatComparison,
  type BenchmarkResult,
  type RoundResults,
  type Side,
} from './benchmarkReport.ts';

const benchmarks = {
  filters: {
    directory: 'packages/pongo/src/benchmarks',
    entry: 'filters.bench.ts',
  },
  upsert: {
    directory: 'packages/pongo/src/benchmarks',
    entry: 'upsert.bench.ts',
  },
  'dumbo-postgresql': {
    directory: 'packages/dumbo/src/benchmarks',
    entry: 'postgresql.bench.ts',
  },
  'dumbo-sqlite': {
    directory: 'packages/dumbo/src/benchmarks',
    entry: 'sqlite.bench.ts',
  },
} as const;

type BenchmarkName = keyof typeof benchmarks;

const benchmarkNames = Object.keys(benchmarks) as BenchmarkName[];

const isBenchmarkName = (name: string): name is BenchmarkName =>
  Object.hasOwn(benchmarks, name);

export type ComparisonOptions = Readonly<{
  base: string;
  rounds: number;
  benchmarks: BenchmarkName[];
}>;

export const parseComparisonArguments = (args: string[]): ComparisonOptions => {
  const { values } = parseArgs({
    args,
    options: {
      base: { type: 'string' },
      rounds: { type: 'string', default: '3' },
      benchmarks: { type: 'string', default: benchmarkNames.join(',') },
    },
  });
  if (!values.base)
    throw new Error(
      'Pass the git ref to compare with, for example --base main',
    );
  const rounds = Number(values.rounds);
  if (!Number.isInteger(rounds) || rounds < 1)
    throw new Error(
      `--rounds must be a positive integer, got ${values.rounds}`,
    );
  const names = values.benchmarks
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.find((name) => !isBenchmarkName(name));
  if (unknown !== undefined)
    throw new Error(
      `Unknown benchmark ${unknown}. Choose from: ${benchmarkNames.join(', ')}`,
    );
  return {
    base: values.base,
    rounds,
    benchmarks: names.filter(isBenchmarkName),
  };
};

const currentLabel = (sourceDirectory: string) =>
  execFileSync('git', ['branch', '--show-current'], {
    cwd: sourceDirectory,
    encoding: 'utf8',
  }).trim() || 'current';

const runBenchmark = ({
  benchmark,
  directory,
  output,
  run,
}: {
  benchmark: BenchmarkName;
  directory: string;
  output: string;
  run: string;
}): BenchmarkResult[] => {
  const { directory: definitions, entry } = benchmarks[benchmark];
  const resultsFile = join(output, `${run}.json`);
  const logFile = join(output, `${run}.log`);
  const log = openSync(logFile, 'w');
  try {
    const { status } = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(definitions, entry)],
      {
        cwd: directory,
        env: { ...process.env, BENCHMARK_RESULTS_FILE: resultsFile },
        stdio: ['ignore', log, log],
      },
    );
    if (status !== 0)
      throw new Error(`${run} failed with exit code ${status}, see ${logFile}`);
  } finally {
    closeSync(log);
  }
  return JSON.parse(readFileSync(resultsFile, 'utf8')) as BenchmarkResult[];
};

export const compareBenchmarks = (sourceDirectory: string, args: string[]) => {
  const options = parseComparisonArguments(args);
  const output = mkdtempSync(join(tmpdir(), 'pongo-benchmark-comparison-'));
  const labels: Record<Side, string> = {
    base: options.base,
    current: currentLabel(sourceDirectory),
  };
  const base = checkOutBase({
    sourceDirectory,
    ref: options.base,
    benchmarkDirectories: [
      ...new Set(options.benchmarks.map((name) => benchmarks[name].directory)),
    ],
  });
  const directories: Record<Side, string> = {
    base: base.sourceDirectory,
    current: sourceDirectory,
  };

  try {
    const rounds: RoundResults[] = [];
    for (const benchmark of options.benchmarks)
      for (let round = 1; round <= options.rounds; round++) {
        const sides: Side[] =
          round % 2 === 1 ? ['base', 'current'] : ['current', 'base'];
        for (const side of sides) {
          console.log(
            `Round ${round}/${options.rounds}: ${benchmark} on ${labels[side]}`,
          );
          rounds.push({
            benchmark,
            side,
            results: runBenchmark({
              benchmark,
              directory: directories[side],
              output,
              run: `${benchmark}-${side}-${round}`,
            }),
          });
        }
      }

    const comparisons = compareRounds(rounds);
    writeFileSync(
      join(output, 'comparison.json'),
      JSON.stringify(
        {
          base: { ref: options.base, commit: base.commit },
          current: labels.current,
          rounds: options.rounds,
          comparisons,
        },
        null,
        2,
      ),
    );
    console.log(`\n${formatComparison(comparisons, labels)}`);
    console.log(`\nLogs and results: ${output}`);
  } finally {
    base.remove();
  }
};

if (import.meta.main) {
  try {
    compareBenchmarks(
      resolve(import.meta.dirname, '../..'),
      process.argv.slice(2),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
