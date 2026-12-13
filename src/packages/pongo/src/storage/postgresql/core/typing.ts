import type { AnyDumboDatabaseDriver } from '@event-driven-io/dumbo';
import type {
  PostgreSQLDriverType,
  PostgreSQLExplain,
} from '@event-driven-io/dumbo/postgresql';
import type {
  AnyPongoDriverOptions,
  PongoClient,
  PongoDb,
  PongoDbCapabilities,
  PongoDriver,
} from '../../../core';

export type AnyPostgreSQLPongoDb = PongoDb<
  PostgreSQLDriverType,
  PongoDbCapabilities<PostgreSQLExplain>
>;

export type AnyPostgreSQLPongoClient = PongoClient<
  PostgreSQLDriverType,
  AnyPostgreSQLPongoDb
>;

export type AnyPostgreSQLPongoDriver = PongoDriver<
  AnyPostgreSQLPongoDb,
  AnyDumboDatabaseDriver,
  AnyPongoDriverOptions
>;
