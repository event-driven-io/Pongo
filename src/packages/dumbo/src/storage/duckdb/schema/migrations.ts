import {
  registerDefaultMigratorOptions,
  type MigratorOptions,
} from '../../../core';

export const DefaultDuckDBMigratorOptions: MigratorOptions = {};

registerDefaultMigratorOptions('DuckDB', DefaultDuckDBMigratorOptions);
