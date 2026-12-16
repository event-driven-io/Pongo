import type { AnyConnection, ConnectionPool } from './connections';
import type {
  AnyDumboDatabaseDriver,
  DatabaseDriverType,
  ExtractDumboDatabaseDriverOptions,
} from './drivers';

export * from './connections';
export * from './drivers';
export * from './errors';
export * from './execute';
export * from './locks';
export * from './query';
export * from './schema';
export * from './serializer';
export * from './sql';
export * from './taskProcessing/abort';
export * from './testing';
export * from './tracing';
export { TypeId, type TypeIdName } from './typeId';

export type Dumbo<ConnectionType extends AnyConnection = AnyConnection> =
  ConnectionPool<ConnectionType>;

export type AnyDumbo<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
> = Dumbo<AnyConnection<DriverType>>;

export type DumboConnectionOptions<
  DatabaseDriver extends AnyDumboDatabaseDriver = AnyDumboDatabaseDriver,
> =
  ExtractDumboDatabaseDriverOptions<DatabaseDriver> extends infer Options
    ? Options extends unknown
      ? {
          driver?: DatabaseDriver;
          driverType?: DatabaseDriver['driverType'];
        } & Omit<Options, 'driver' | 'driverType'>
      : never
    : never;
