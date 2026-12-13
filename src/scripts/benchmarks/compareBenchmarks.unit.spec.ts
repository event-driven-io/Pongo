import { describe, expect, it } from 'vitest';
import { parseComparisonArguments } from './compareBenchmarks.ts';

describe('parseComparisonArguments', () => {
  it('runs every benchmark in three rounds by default', () => {
    expect(parseComparisonArguments(['--base', 'main'])).toEqual({
      base: 'main',
      rounds: 3,
      benchmarks: ['filters', 'upsert', 'dumbo-postgresql', 'dumbo-sqlite'],
    });
  });

  it('runs the chosen benchmarks in the chosen number of rounds', () => {
    expect(
      parseComparisonArguments([
        '--base',
        'v0.17.0',
        '--rounds',
        '5',
        '--benchmarks',
        'filters,dumbo-sqlite',
      ]),
    ).toEqual({
      base: 'v0.17.0',
      rounds: 5,
      benchmarks: ['filters', 'dumbo-sqlite'],
    });
  });

  it('requires the base to compare with', () => {
    expect(() => parseComparisonArguments([])).toThrow(
      'Pass the git ref to compare with, for example --base main',
    );
  });

  it('rejects a number of rounds that is not a positive integer', () => {
    expect(() =>
      parseComparisonArguments(['--base', 'main', '--rounds', '0']),
    ).toThrow('--rounds must be a positive integer, got 0');
  });

  it('rejects an unknown benchmark', () => {
    expect(() =>
      parseComparisonArguments(['--base', 'main', '--benchmarks', 'finds']),
    ).toThrow(
      'Unknown benchmark finds. Choose from: filters, upsert, dumbo-postgresql, dumbo-sqlite',
    );
  });
});
