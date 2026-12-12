import type {
  SQLiteDriverType,
  SQLiteExplain,
} from '@event-driven-io/dumbo/sqlite';
import type { PongoClient, PongoDb, PongoDbCapabilities } from '../../../core';

export type AnySQLitePongoDb = PongoDb<
  SQLiteDriverType,
  PongoDbCapabilities<SQLiteExplain>
>;

export type AnySQLitePongoClient = PongoClient<
  SQLiteDriverType,
  AnySQLitePongoDb
>;
