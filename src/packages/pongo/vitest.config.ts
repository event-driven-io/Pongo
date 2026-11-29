import { defineConfig } from 'vitest/config';
import { openTelemetry } from '../../vitest.shared.ts';

export default defineConfig({
  test: {
    ...openTelemetry,
    projects: [
      './vitest.unit.config.ts',
      './vitest.sqlite.config.ts',
      './vitest.postgresql.config.ts',
      './vitest.mongodb.config.ts',
    ],
  },
});
