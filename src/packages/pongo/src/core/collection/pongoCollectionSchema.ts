import type { SQL, SQLTableReference } from '@event-driven-io/dumbo';
import type {
  DeleteOneOptions,
  PongoAggregationStage,
  FindOptions,
  OptionalUnlessRequiredIdAndVersion,
  PongoFilter,
  PongoUpdate,
  ReplaceOneOptions,
  UpdateOneOptions,
  WithId,
  WithIdAndVersion,
  WithoutId,
} from '../typing';
import type { PongoCollectionComponent } from '../schema';

export type PongoLookupTarget = Readonly<{
  tableReference: SQLTableReference;
  collection: PongoCollectionComponent | undefined;
}>;

export type PongoLookupTargets = ReadonlyMap<string, PongoLookupTarget>;

export type PongoCollectionSQLBuilder = {
  createCollection: () => SQL[];
  insertOne: <T>(document: OptionalUnlessRequiredIdAndVersion<T>) => SQL;
  insertMany: <T>(documents: OptionalUnlessRequiredIdAndVersion<T>[]) => SQL;
  insertOrReplace: <T>(documents: Array<WithId<T>>) => SQL;
  replaceOrInsertOne: <T>(
    filter: PongoFilter<T> | SQL,
    document: WithoutId<T>,
    newId: string,
  ) => SQL;
  updateOne: <T>(
    filter: PongoFilter<T> | SQL,
    update: PongoUpdate<T> | SQL,
    options?: UpdateOneOptions,
  ) => SQL;
  replaceOne: <T>(
    filter: PongoFilter<T> | SQL,
    document: WithoutId<T>,
    options?: ReplaceOneOptions,
  ) => SQL;
  updateMany: <T>(
    filter: PongoFilter<T> | SQL,
    update: PongoUpdate<T> | SQL,
  ) => SQL;
  deleteOne: <T>(
    filter: PongoFilter<T> | SQL,
    options?: DeleteOneOptions,
  ) => SQL;
  deleteMany: <T>(filter: PongoFilter<T> | SQL) => SQL;
  replaceMany: <T>(
    documents: Array<WithIdAndVersion<T>> | Array<WithId<T>>,
  ) => SQL;
  deleteManyByIds: (ids: Array<{ _id: string; _version?: bigint }>) => SQL;
  findOne: <T>(filter: PongoFilter<T> | SQL) => SQL;
  find: <T>(filter: PongoFilter<T> | SQL, options?: FindOptions) => SQL;
  countDocuments: <T>(filter: PongoFilter<T> | SQL) => SQL;
  aggregate: (
    stages: PongoAggregationStage[],
    targets: PongoLookupTargets,
  ) => SQL;
  drop: () => SQL;
};
