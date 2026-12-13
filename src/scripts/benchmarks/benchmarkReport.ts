export type BenchmarkResult = Readonly<{ name: string; opsPerSec: number }>;

export type Side = 'base' | 'current';

export type RoundResults = Readonly<{
  benchmark: string;
  side: Side;
  results: readonly BenchmarkResult[];
}>;

export type Samples = Readonly<{ median: number; min: number; max: number }>;

export type ScenarioComparison = Readonly<{
  benchmark: string;
  scenario: string;
  base?: Samples;
  current?: Samples;
  change?: number;
  withinNoise?: boolean;
}>;

const samplesOf = (values: readonly number[]): Samples => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return {
    median:
      sorted.length % 2 === 1
        ? sorted[middle]!
        : (sorted[middle - 1]! + sorted[middle]!) / 2,
    min: sorted[0]!,
    max: sorted.at(-1)!,
  };
};

export const compareRounds = (
  rounds: readonly RoundResults[],
): ScenarioComparison[] => {
  const scenarios = new Map<
    string,
    { benchmark: string; scenario: string } & Record<Side, number[]>
  >();
  for (const { benchmark, side, results } of rounds)
    for (const { name, opsPerSec } of results) {
      const key = JSON.stringify([benchmark, name]);
      const scenario = scenarios.get(key) ?? {
        benchmark,
        scenario: name,
        base: [],
        current: [],
      };
      scenario[side].push(opsPerSec);
      scenarios.set(key, scenario);
    }

  return [...scenarios.values()].map(({ benchmark, scenario, ...sides }) => {
    const base = sides.base.length ? samplesOf(sides.base) : undefined;
    const current = sides.current.length ? samplesOf(sides.current) : undefined;
    if (!base || !current)
      return {
        benchmark,
        scenario,
        ...(base ? { base } : {}),
        ...(current ? { current } : {}),
      };
    return {
      benchmark,
      scenario,
      base,
      current,
      change: (current.median - base.median) / base.median,
      withinNoise: base.min <= current.max && current.min <= base.max,
    };
  });
};

const opsPerSec = (value: number) =>
  value.toLocaleString('en-US', { maximumFractionDigits: value < 10 ? 2 : 0 });

const samplesCell = (samples: Samples | undefined) =>
  samples
    ? `${opsPerSec(samples.median)} (${opsPerSec(samples.min)}-${opsPerSec(samples.max)})`
    : '-';

const changeCell = (
  { base, current, change, withinNoise }: ScenarioComparison,
  labels: Record<Side, string>,
) => {
  if (!base) return `only in ${labels.current}`;
  if (!current || change === undefined) return `only in ${labels.base}`;
  const percent = `${change >= 0 ? '+' : ''}${(change * 100).toFixed(1)}%`;
  return withinNoise ? `${percent} (within noise)` : percent;
};

const formatBenchmark = (
  benchmark: string,
  comparisons: readonly ScenarioComparison[],
  labels: Record<Side, string>,
) => {
  const rows = [
    ['Scenario', labels.base, labels.current, 'Change'],
    ...comparisons.map((comparison) => [
      comparison.scenario,
      samplesCell(comparison.base),
      samplesCell(comparison.current),
      changeCell(comparison, labels),
    ]),
  ];
  const width = (column: number) =>
    Math.max(...rows.map((row) => row[column]!.length));
  return [
    `${benchmark} (ops/sec: median, min-max over rounds)`,
    ...rows.map(
      ([scenario, base, current, change]) =>
        `  ${scenario!.padEnd(width(0))}  ${base!.padEnd(width(1))} ${current!.padEnd(width(2))} ${change}`,
    ),
  ].join('\n');
};

export const formatComparison = (
  comparisons: readonly ScenarioComparison[],
  labels: Record<Side, string>,
): string =>
  [...new Set(comparisons.map(({ benchmark }) => benchmark))]
    .map((benchmark) =>
      formatBenchmark(
        benchmark,
        comparisons.filter((comparison) => comparison.benchmark === benchmark),
        labels,
      ),
    )
    .join('\n\n');
