import { writeFileSync } from 'node:fs';
import type { run } from 'mitata';

type BenchmarkRuns = Awaited<ReturnType<typeof run>>;

export const reportBenchmarkResults = ({ benchmarks }: BenchmarkRuns) => {
  const rows = benchmarks.flatMap((trial) =>
    trial.runs
      .filter((r) => r.stats !== undefined)
      .map((r) => {
        const match = r.name.match(/^(\d+)\s/);
        const multiplier = match ? parseInt(match[1]!, 10) : 1;
        const opsPerSec = (multiplier * 1e9) / r.stats.avg;
        return { name: r.name, opsPerSec };
      }),
  );

  const nameWidth = Math.max(...rows.map((r) => r.name.length));
  console.log('\nops/sec');
  console.log('-'.repeat(nameWidth + 20));
  for (const { name, opsPerSec } of rows) {
    console.log(
      `${name.padEnd(nameWidth)}  ${Math.round(opsPerSec).toLocaleString().padStart(12)} ops/sec`,
    );
  }

  const resultsFile = process.env.BENCHMARK_RESULTS_FILE;
  if (resultsFile) writeFileSync(resultsFile, JSON.stringify(rows, null, 2));
};
