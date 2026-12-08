import {
  dumboDatabaseDriverRegistry,
  type DumboConnectionOptions,
  type DumboDatabaseDriver,
} from '../../core';
import {
  DuckDBDriverType,
  type DuckDBConnection,
} from './connections/connection';
import {
  duckdbPool,
  type DuckDBPool,
  type DuckDBPoolOptions,
} from './pool/pool';
import { DefaultDuckDBMigratorOptions, duckdbMetadata } from './schema';
import { duckdbFormatter } from './sql/formatter';

export const duckdbDumboDriver = {
  driverType: DuckDBDriverType,
  createPool: (options) => duckdbPool(options),
  sqlFormatter: duckdbFormatter,
  defaultMigratorOptions: DefaultDuckDBMigratorOptions,
  canHandle: (options) =>
    'driverType' in options && options.driverType === DuckDBDriverType,
  databaseMetadata: duckdbMetadata,
} satisfies DumboDatabaseDriver<
  DuckDBConnection,
  DuckDBPoolOptions,
  DuckDBPool
>;

export const useDuckDBDumboDriver = (): void => {
  dumboDatabaseDriverRegistry.register(DuckDBDriverType, duckdbDumboDriver);
};

export type DuckDBDumboConnectionOptions = DumboConnectionOptions<
  typeof duckdbDumboDriver
>;

useDuckDBDumboDriver();
