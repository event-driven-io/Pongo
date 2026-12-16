import { defineConfig } from 'vitest/config';
import { openTelemetry } from './vitest.shared.ts';
import { typeProjects } from './vitest.types.config.ts';

export default defineConfig({
  test: {
    ...(process.env.CI ? {} : { maxWorkers: '50%' }),
    ...openTelemetry,
    projects: [
      'packages/pongo-shims/vitest.config.ts',
      'packages/dumbo/vitest.unit.config.ts',
      'packages/dumbo/vitest.sqlite.config.ts',
      'packages/dumbo/vitest.postgresql.config.ts',
      'packages/dumbo/vitest.duckdb.config.ts',
      'vitest.cloudflare.config.ts',
      'packages/pongo/vitest.unit.config.ts',
      'packages/pongo/vitest.sqlite.config.ts',
      'packages/pongo/vitest.postgresql.config.ts',
      'packages/pongo/vitest.mongodb.config.ts',
      'packages/testing/vitest.unit.config.ts',
      'packages/testing/vitest.postgresql.config.ts',
      'packages/testing/vitest.mongodb.config.ts',
      ...typeProjects,
      {
        extends: false,
        test: {
          name: 'bundle',
          environment: 'node',
          include: ['e2e/bundleBoundaries.bundle.spec.ts'],
          globalSetup: ['e2e/buildBundles.ts'],
        },
      },
      {
        extends: false,
        test: {
          name: 'scripts',
          environment: 'node',
          include: ['scripts/**/*.spec.ts'],
        },
      },
      {
        extends: false,
        test: {
          name: 'agents',
          environment: 'node',
          include: ['../.agents/**/*.spec.ts', '../.opencode/**/*.spec.ts'],
        },
      },
    ],
  },
});
