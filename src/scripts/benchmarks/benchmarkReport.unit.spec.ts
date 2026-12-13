import { describe, expect, it } from 'vitest';
import { compareRounds, formatComparison } from './benchmarkReport.ts';

describe('compareRounds', () => {
  it('compares the median of each scenario between base and current', () => {
    const comparisons = compareRounds([
      {
        benchmark: 'filters',
        side: 'base',
        results: [{ name: 'PG equality', opsPerSec: 100 }],
      },
      {
        benchmark: 'filters',
        side: 'current',
        results: [{ name: 'PG equality', opsPerSec: 150 }],
      },
      {
        benchmark: 'filters',
        side: 'current',
        results: [{ name: 'PG equality', opsPerSec: 130 }],
      },
      {
        benchmark: 'filters',
        side: 'base',
        results: [{ name: 'PG equality', opsPerSec: 110 }],
      },
      {
        benchmark: 'filters',
        side: 'base',
        results: [{ name: 'PG equality', opsPerSec: 90 }],
      },
      {
        benchmark: 'filters',
        side: 'current',
        results: [{ name: 'PG equality', opsPerSec: 140 }],
      },
    ]);

    expect(comparisons).toEqual([
      {
        benchmark: 'filters',
        scenario: 'PG equality',
        base: { median: 100, min: 90, max: 110 },
        current: { median: 140, min: 130, max: 150 },
        change: 0.4,
        withinNoise: false,
      },
    ]);
  });

  it('takes the mean of the two middle values when a side has an even number of rounds', () => {
    const [comparison] = compareRounds([
      {
        benchmark: 'upsert',
        side: 'base',
        results: [{ name: 'insert', opsPerSec: 10 }],
      },
      {
        benchmark: 'upsert',
        side: 'base',
        results: [{ name: 'insert', opsPerSec: 20 }],
      },
      {
        benchmark: 'upsert',
        side: 'current',
        results: [{ name: 'insert', opsPerSec: 15 }],
      },
    ]);

    expect(comparison!.base).toEqual({ median: 15, min: 10, max: 20 });
  });

  it('marks a change as within noise when the ranges of both sides overlap', () => {
    const [comparison] = compareRounds([
      {
        benchmark: 'filters',
        side: 'base',
        results: [{ name: 'PG range', opsPerSec: 100 }],
      },
      {
        benchmark: 'filters',
        side: 'base',
        results: [{ name: 'PG range', opsPerSec: 120 }],
      },
      {
        benchmark: 'filters',
        side: 'current',
        results: [{ name: 'PG range', opsPerSec: 115 }],
      },
      {
        benchmark: 'filters',
        side: 'current',
        results: [{ name: 'PG range', opsPerSec: 125 }],
      },
    ]);

    expect(comparison!.withinNoise).toBe(true);
  });

  it('keeps scenarios that only one side ran, without a change', () => {
    const comparisons = compareRounds([
      {
        benchmark: 'filters',
        side: 'base',
        results: [{ name: 'PG removed', opsPerSec: 5 }],
      },
      {
        benchmark: 'filters',
        side: 'current',
        results: [{ name: 'PG added', opsPerSec: 7 }],
      },
    ]);

    expect(comparisons).toEqual([
      {
        benchmark: 'filters',
        scenario: 'PG removed',
        base: { median: 5, min: 5, max: 5 },
      },
      {
        benchmark: 'filters',
        scenario: 'PG added',
        current: { median: 7, min: 7, max: 7 },
      },
    ]);
  });

  it('keeps the same scenario name apart in different benchmarks', () => {
    const comparisons = compareRounds([
      {
        benchmark: 'dumbo-postgresql',
        side: 'base',
        results: [{ name: 'insert', opsPerSec: 1 }],
      },
      {
        benchmark: 'dumbo-sqlite',
        side: 'base',
        results: [{ name: 'insert', opsPerSec: 2 }],
      },
    ]);

    expect(
      comparisons.map(({ benchmark, scenario }) => [benchmark, scenario]),
    ).toEqual([
      ['dumbo-postgresql', 'insert'],
      ['dumbo-sqlite', 'insert'],
    ]);
  });
});

describe('formatComparison', () => {
  it('lists each benchmark with the medians, ranges and change of its scenarios', () => {
    const report = formatComparison(
      [
        {
          benchmark: 'filters',
          scenario: 'PG equality',
          base: { median: 100, min: 90, max: 110 },
          current: { median: 140, min: 130, max: 150 },
          change: 0.4,
          withinNoise: false,
        },
        {
          benchmark: 'filters',
          scenario: 'PG range',
          base: { median: 1200, min: 1000, max: 1250 },
          current: { median: 1180, min: 1100, max: 1300 },
          change: -0.0167,
          withinNoise: true,
        },
        {
          benchmark: 'filters',
          scenario: 'PG lookup',
          current: { median: 7, min: 7, max: 7 },
        },
      ],
      { base: 'main', current: 'aggregation' },
    );

    expect(report).toBe(
      [
        'filters (ops/sec: median, min-max over rounds)',
        '  Scenario     main                aggregation         Change',
        '  PG equality  100 (90-110)        140 (130-150)       +40.0%',
        '  PG range     1,200 (1,000-1,250) 1,180 (1,100-1,300) -1.7% (within noise)',
        '  PG lookup    -                   7 (7-7)             only in aggregation',
      ].join('\n'),
    );
  });

  it('keeps two decimals for scenarios slower than ten operations per second', () => {
    const report = formatComparison(
      [
        {
          benchmark: 'filters',
          scenario: 'PG scan',
          base: { median: 3.456, min: 3.1, max: 3.9 },
          current: { median: 0.4, min: 0.38, max: 0.42 },
          change: -0.88,
          withinNoise: false,
        },
      ],
      { base: 'main', current: 'aggregation' },
    );

    expect(report).toBe(
      [
        'filters (ops/sec: median, min-max over rounds)',
        '  Scenario  main           aggregation     Change',
        '  PG scan   3.46 (3.1-3.9) 0.4 (0.38-0.42) -88.0%',
      ].join('\n'),
    );
  });
});
