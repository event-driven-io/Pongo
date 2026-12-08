import { defineConfig } from 'vitest/config';
import shared from '../../vitest.shared.ts';

export default defineConfig({
  ...shared,
  test: {
    ...shared.test,
    name: '@event-driven-io/dumbo (duckdb)',
    pool: 'forks',
    execArgv: ['--expose-gc'],
    include: ['**/duckdb/**/*.int.spec.ts', '**/duckdb/**/*.e2e.spec.ts'],
  },
});
