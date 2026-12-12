import type {
  PostgreSQLDriverType,
  PostgreSQLExplain,
} from '@event-driven-io/dumbo/postgresql';
import type { PongoClient, PongoDb, PongoDbCapabilities } from '../../../core';

export type AnyPostgreSQLPongoDb = PongoDb<
  PostgreSQLDriverType,
  PongoDbCapabilities<PostgreSQLExplain>
>;

export type AnyPostgreSQLPongoClient = PongoClient<
  PostgreSQLDriverType,
  AnyPostgreSQLPongoDb
>;
