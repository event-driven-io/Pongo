import type { AnyDumboDatabaseDriver } from '@event-driven-io/dumbo';
import type {
  SQLiteDriverType,
  SQLiteExplain,
} from '@event-driven-io/dumbo/sqlite';
import type {
  AnyPongoDriverOptions,
  PongoClient,
  PongoDb,
  PongoDbCapabilities,
  PongoDriver,
} from '../../../core';

export type AnySQLitePongoDb = PongoDb<
  SQLiteDriverType,
  PongoDbCapabilities<SQLiteExplain>
>;

export type AnySQLitePongoClient = PongoClient<
  SQLiteDriverType,
  AnySQLitePongoDb
>;

export type AnySQLitePongoDriver = PongoDriver<
  AnySQLitePongoDb,
  AnyDumboDatabaseDriver,
  AnyPongoDriverOptions
>;
