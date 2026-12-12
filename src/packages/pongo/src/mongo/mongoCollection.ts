import type {
  Abortable,
  AbstractCursorOptions,
  AggregateOptions,
  AggregationCursor,
  AnyBulkWriteOperation,
  BSONSerializeOptions,
  BulkWriteOptions,
  BulkWriteResult,
  ChangeStream,
  ChangeStreamDocument,
  ChangeStreamOptions,
  CommandOperationOptions,
  CountDocumentsOptions,
  CountOptions,
  CreateIndexesOptions,
  Db,
  DeleteOptions,
  DeleteResult,
  Document,
  DropCollectionOptions,
  EnhancedOmit,
  EstimatedDocumentCountOptions,
  Filter,
  FindOneAndDeleteOptions,
  FindOneAndReplaceOptions,
  FindOneAndUpdateOptions,
  FindOptions,
  Flatten,
  Hint,
  IndexDescription,
  IndexDescriptionCompact,
  IndexDescriptionInfo,
  IndexInformationOptions,
  IndexSpecification,
  InferIdType,
  InsertManyResult,
  InsertOneOptions,
  InsertOneResult,
  ListIndexesCursor,
  ListSearchIndexesCursor,
  ListSearchIndexesOptions,
  ModifyResult,
  Collection as MongoCollection,
  FindCursor as MongoFindCursor,
  ObjectId,
  OperationOptions,
  OptionalUnlessRequiredId,
  OrderedBulkOperation,
  ReadConcern,
  ReadPreference,
  RenameOptions,
  ReplaceOptions,
  SearchIndexDescription,
  UnorderedBulkOperation,
  UpdateFilter,
  UpdateOptions,
  UpdateResult,
  WithId,
  WithoutId,
  WriteConcern,
} from '@event-driven-io/pongo-shims/mongodb';
import {
  NotImplementedError,
  type CollectionOperationOptions,
  type DocumentHandler,
  type HandleOptions,
  type PongoAggregationStage,
  type PongoCollection,
  type PongoFilter,
  type FindOptions as PongoFindOptions,
  type PongoHandleResult,
  type OptionalUnlessRequiredId as PongoOptionalUnlessRequiredId,
  type PongoSession,
  type PongoUpdate,
} from '../core';
import type { Db as ShimDb } from '../shim';
import { FindCursor } from './findCursor';

const toCollectionOperationOptions = (
  options: (OperationOptions & Abortable) | undefined,
): CollectionOperationOptions | undefined => {
  if (!options?.session && options?.timeoutMS === undefined && !options?.signal)
    return undefined;

  const pongoOptions: CollectionOperationOptions = {};

  if (options.session) {
    pongoOptions.session = options.session as unknown as PongoSession;
  }
  if (options.timeoutMS !== undefined) {
    pongoOptions.timeoutMS = options.timeoutMS;
  }
  if (options.signal) {
    pongoOptions.abort = { signal: options.signal };
  }

  return pongoOptions;
};

const toFindOptions = (
  options: (FindOptions & Abortable) | undefined,
): PongoFindOptions | undefined => {
  const collectionOperationOptions = toCollectionOperationOptions(options);

  if (
    !collectionOperationOptions &&
    !options?.limit &&
    !options?.skip &&
    !options?.sort
  ) {
    return undefined;
  }

  const pongoFindOptions: PongoFindOptions = { ...collectionOperationOptions };

  if (options?.limit !== undefined) {
    pongoFindOptions.limit = options.limit;
  }
  if (options?.skip !== undefined) {
    pongoFindOptions.skip = options.skip;
  }
  if (options?.sort !== undefined) {
    pongoFindOptions.sort = options.sort as { [field: string]: 1 | -1 };
  }

  return pongoFindOptions;
};

export class Collection<T extends Document> implements MongoCollection<T> {
  private collection: PongoCollection<T>;
  private database: ShimDb;

  constructor(database: ShimDb, collection: PongoCollection<T>) {
    this.collection = collection;
    this.database = database;
  }
  get db(): Db {
    return this.database as unknown as Db;
  }
  get dbName(): string {
    return this.collection.dbName;
  }
  get collectionName(): string {
    return this.collection.collectionName;
  }
  get namespace(): string {
    return `${this.dbName}.${this.collectionName}`;
  }
  get readConcern(): ReadConcern | undefined {
    return undefined;
  }
  get readPreference(): ReadPreference | undefined {
    return undefined;
  }
  get bsonOptions(): BSONSerializeOptions {
    return {};
  }
  get writeConcern(): WriteConcern | undefined {
    return undefined;
  }
  get hint(): Hint | undefined {
    return undefined;
  }
  get timeoutMS(): number | undefined {
    return undefined;
  }
  set hint(v: Hint | undefined) {
    throw new NotImplementedError();
  }
  async insertOne(
    doc: OptionalUnlessRequiredId<T>,
    options?: InsertOneOptions,
  ): Promise<InsertOneResult<T>> {
    const result = await this.collection.insertOne(
      doc as unknown as PongoOptionalUnlessRequiredId<T>,
      toCollectionOperationOptions(options),
    );
    return {
      acknowledged: result.acknowledged,
      insertedId: result.insertedId as unknown as InferIdType<T>,
    };
  }
  async insertMany(
    docs: OptionalUnlessRequiredId<T>[],
    options?: BulkWriteOptions,
  ): Promise<InsertManyResult<T>> {
    const result = await this.collection.insertMany(
      docs as unknown as PongoOptionalUnlessRequiredId<T>[],
      toCollectionOperationOptions(options),
    );
    return {
      acknowledged: result.acknowledged,
      insertedIds: result.insertedIds as unknown as InferIdType<T>[],
      insertedCount: result.insertedCount,
    };
  }
  bulkWrite(
    _operations: AnyBulkWriteOperation<T>[],
    _options?: BulkWriteOptions,
  ): Promise<BulkWriteResult> {
    throw new NotImplementedError();
  }
  async updateOne(
    filter: Filter<T>,
    update: Document[] | UpdateFilter<T>,
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>> {
    const result = await this.collection.updateOne(
      filter as unknown as PongoFilter<T>,
      update as unknown as PongoUpdate<T>,
      toCollectionOperationOptions(options),
    );

    return {
      acknowledged: result.acknowledged,
      matchedCount: Number(result.matchedCount),
      modifiedCount: Number(result.modifiedCount),
      upsertedCount: result.upsertedCount,
      upsertedId: result.upsertedId as unknown as InferIdType<T>,
    };
  }
  async replaceOne(
    filter: Filter<T>,
    document: WithoutId<T>,
    options?: ReplaceOptions,
  ): Promise<UpdateResult<T>> {
    const result = await this.collection.replaceOne(
      filter as unknown as PongoFilter<T>,
      document,
      {
        ...toCollectionOperationOptions(options),
        upsert: options?.upsert ?? false,
      },
    );

    return {
      acknowledged: result.acknowledged,
      matchedCount: Number(result.matchedCount),
      modifiedCount: Number(result.modifiedCount),
      upsertedCount: result.upsertedCount,
      upsertedId: result.upsertedId as unknown as InferIdType<T>,
    };
  }
  async updateMany(
    filter: Filter<T>,
    update: Document[] | UpdateFilter<T>,
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>> {
    const result = await this.collection.updateMany(
      filter as unknown as PongoFilter<T>,
      update as unknown as PongoUpdate<T>,
      toCollectionOperationOptions(options),
    );

    return {
      acknowledged: result.acknowledged,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      upsertedCount: 0,
      upsertedId: null,
    };
  }
  async deleteOne(
    filter?: Filter<T>,
    options?: DeleteOptions,
  ): Promise<DeleteResult> {
    const result = await this.collection.deleteOne(
      filter as PongoFilter<T>,
      toCollectionOperationOptions(options),
    );

    return {
      acknowledged: result.acknowledged,
      deletedCount: Number(result.deletedCount),
    };
  }
  async deleteMany(
    filter?: Filter<T>,
    options?: DeleteOptions,
  ): Promise<DeleteResult> {
    const result = await this.collection.deleteMany(
      filter as PongoFilter<T>,
      toCollectionOperationOptions(options),
    );

    return {
      acknowledged: result.acknowledged,
      deletedCount: result.deletedCount,
    };
  }
  async rename(
    newName: string,
    options?: RenameOptions,
  ): Promise<Collection<Document>> {
    await this.collection.rename(
      newName,
      toCollectionOperationOptions(options),
    );

    return this as unknown as Collection<Document>;
  }
  drop(options?: DropCollectionOptions): Promise<boolean> {
    return this.collection.drop(toCollectionOperationOptions(options));
  }
  findOne(): Promise<WithId<T> | null>;
  findOne(filter: Filter<T>): Promise<WithId<T> | null>;
  findOne(
    filter: Filter<T>,
    options: FindOptions & Abortable,
  ): Promise<WithId<T> | null>;
  findOne<TS = T>(): Promise<TS | null>;
  findOne<TS = T>(filter: Filter<TS>): Promise<TS | null>;
  findOne<TS = T>(
    filter: Filter<TS>,
    options?: FindOptions & Abortable,
  ): Promise<TS | null>;
  async findOne(
    filter?: unknown,
    options?: FindOptions & Abortable,
  ): Promise<WithId<T> | T | null> {
    return await this.collection.findOne(
      filter as PongoFilter<T>,
      toCollectionOperationOptions(options),
    );
  }
  find(): MongoFindCursor<WithId<T>>;
  find(
    filter: Filter<T>,
    options?: FindOptions & Abortable,
  ): MongoFindCursor<WithId<T>>;
  find<T extends Document>(
    filter: Filter<T>,
    options?: FindOptions & Abortable,
  ): MongoFindCursor<T>;
  find(
    filter?: unknown,
    options?: FindOptions & Abortable,
  ): MongoFindCursor<WithId<T>> | MongoFindCursor<T> {
    return new FindCursor(
      this.collection.find(filter as PongoFilter<T>, toFindOptions(options)),
    ) as unknown as MongoFindCursor<T>;
  }
  options(_options?: OperationOptions): Promise<Document> {
    throw new NotImplementedError();
  }
  isCapped(_options?: OperationOptions): Promise<boolean> {
    throw new NotImplementedError();
  }
  createIndex(
    _indexSpec: IndexSpecification,
    _options?: CreateIndexesOptions,
  ): Promise<string> {
    throw new NotImplementedError();
  }
  createIndexes(
    _indexSpecs: IndexDescription[],
    _options?: CreateIndexesOptions,
  ): Promise<string[]> {
    throw new NotImplementedError();
  }
  dropIndex(
    _indexName: string,
    _options?: CommandOperationOptions,
  ): Promise<Document> {
    throw new NotImplementedError();
  }
  dropIndexes(_options?: CommandOperationOptions): Promise<boolean> {
    throw new NotImplementedError();
  }
  listIndexes(_options?: AbstractCursorOptions): ListIndexesCursor {
    throw new NotImplementedError();
  }
  indexExists(
    _indexes: string | string[],
    _options?: AbstractCursorOptions,
  ): Promise<boolean> {
    throw new NotImplementedError();
  }
  indexInformation(
    options: IndexInformationOptions & { full: true },
  ): Promise<IndexDescriptionInfo[]>;
  indexInformation(
    options: IndexInformationOptions & { full?: false | undefined },
  ): Promise<IndexDescriptionCompact>;
  indexInformation(
    options: IndexInformationOptions,
  ): Promise<IndexDescriptionCompact | IndexDescriptionInfo[]>;
  indexInformation(): Promise<IndexDescriptionCompact>;
  indexInformation(
    _options?: unknown,
  ):
    | Promise<IndexDescriptionInfo[]>
    | Promise<IndexDescriptionCompact>
    | Promise<IndexDescriptionCompact | IndexDescriptionInfo[]> {
    throw new NotImplementedError();
  }
  async estimatedDocumentCount(
    options?: EstimatedDocumentCountOptions,
  ): Promise<number> {
    return Number(
      await this.collection.countDocuments(
        {},
        toCollectionOperationOptions(options),
      ),
    );
  }
  async countDocuments(
    filter?: Filter<T>,
    options?: CountDocumentsOptions & Abortable,
  ): Promise<number> {
    return Number(
      await this.collection.countDocuments(
        filter as PongoFilter<T>,
        toCollectionOperationOptions(options),
      ),
    );
  }
  distinct<Key extends '_id' | keyof EnhancedOmit<T, '_id'>>(
    key: Key,
  ): Promise<Flatten<WithId<T>[Key]>[]>;
  distinct<Key extends '_id' | keyof EnhancedOmit<T, '_id'>>(
    key: Key,
    filter: Filter<T>,
  ): Promise<Flatten<WithId<T>[Key]>[]>;
  distinct<Key extends '_id' | keyof EnhancedOmit<T, '_id'>>(
    key: Key,
    filter: Filter<T>,
    options: CommandOperationOptions,
  ): Promise<Flatten<WithId<T>[Key]>[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  distinct(key: string): Promise<any[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  distinct(key: string, filter: Filter<T>): Promise<any[]>;
  distinct(
    key: string,
    filter: Filter<T>,
    options: CommandOperationOptions, // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any[]>;
  distinct(
    _key: unknown,
    _filter?: unknown,
    _options?: unknown,
  ): Promise<unknown[]> {
    throw new NotImplementedError();
  }
  indexes(
    options: IndexInformationOptions & { full?: true | undefined },
  ): Promise<IndexDescriptionInfo[]>;
  indexes(
    options: IndexInformationOptions & { full: false },
  ): Promise<IndexDescriptionCompact>;
  indexes(
    options: IndexInformationOptions,
  ): Promise<IndexDescriptionCompact | IndexDescriptionInfo[]>;
  indexes(options?: AbstractCursorOptions): Promise<IndexDescriptionInfo[]>;
  indexes(
    _options?: unknown,
  ):
    | Promise<IndexDescriptionInfo[]>
    | Promise<IndexDescriptionCompact>
    | Promise<IndexDescriptionCompact | IndexDescriptionInfo[]> {
    throw new NotImplementedError();
  }
  findOneAndDelete(
    filter: Filter<T>,
    options: FindOneAndDeleteOptions & { includeResultMetadata: true },
  ): Promise<ModifyResult<T>>;
  findOneAndDelete(
    filter: Filter<T>,
    options: FindOneAndDeleteOptions & { includeResultMetadata: false },
  ): Promise<WithId<T> | null>;
  findOneAndDelete(
    filter: Filter<T>,
    options: FindOneAndDeleteOptions,
  ): Promise<WithId<T> | null>;
  findOneAndDelete(filter: Filter<T>): Promise<WithId<T> | null>;
  findOneAndDelete(
    filter: unknown,
    options?: FindOneAndDeleteOptions,
  ): Promise<WithId<T> | null | ModifyResult<T>> {
    return this.collection.findOneAndDelete(
      filter as PongoFilter<T>,
      toCollectionOperationOptions(options),
    ) as Promise<WithId<T> | null>;
  }
  findOneAndReplace(
    filter: Filter<T>,
    replacement: WithoutId<T>,
    options: FindOneAndReplaceOptions & { includeResultMetadata: true },
  ): Promise<ModifyResult<T>>;
  findOneAndReplace(
    filter: Filter<T>,
    replacement: WithoutId<T>,
    options: FindOneAndReplaceOptions & { includeResultMetadata: false },
  ): Promise<WithId<T> | null>;
  findOneAndReplace(
    filter: Filter<T>,
    replacement: WithoutId<T>,
    options: FindOneAndReplaceOptions,
  ): Promise<WithId<T> | null>;
  findOneAndReplace(
    filter: Filter<T>,
    replacement: WithoutId<T>,
  ): Promise<WithId<T> | null>;
  findOneAndReplace(
    filter: unknown,
    replacement: unknown,
    options?: FindOneAndReplaceOptions,
  ): Promise<WithId<T> | null | ModifyResult<T>> {
    return this.collection.findOneAndReplace(
      filter as PongoFilter<T>,
      replacement as WithoutId<T>,
      toCollectionOperationOptions(options),
    ) as Promise<WithId<T> | null>;
  }
  findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options: FindOneAndUpdateOptions & { includeResultMetadata: true },
  ): Promise<ModifyResult<T>>;
  findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options: FindOneAndUpdateOptions & { includeResultMetadata: false },
  ): Promise<WithId<T> | null>;
  findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options: FindOneAndUpdateOptions,
  ): Promise<WithId<T> | null>;
  findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
  ): Promise<WithId<T> | null>;
  findOneAndUpdate(
    filter: unknown,
    update: unknown,
    options?: FindOneAndUpdateOptions,
  ): Promise<WithId<T> | null | ModifyResult<T>> {
    return this.collection.findOneAndUpdate(
      filter as PongoFilter<T>,
      update as PongoUpdate<T>,
      toCollectionOperationOptions(options),
    ) as Promise<WithId<T> | null>;
  }
  aggregate<T extends Document = Document>(
    pipeline?: Document[],
    options?: AggregateOptions & Abortable,
  ): AggregationCursor<T> {
    return new FindCursor(
      this.collection.aggregate(
        (pipeline ?? []) as PongoAggregationStage[],
        toCollectionOperationOptions(options),
      ),
    ) as unknown as AggregationCursor<T>;
  }
  watch<
    TLocal extends Document = T,
    TChange extends Document = ChangeStreamDocument<TLocal>,
  >(
    _pipeline?: Document[],
    _options?: ChangeStreamOptions,
  ): ChangeStream<TLocal, TChange> {
    throw new NotImplementedError();
  }
  initializeUnorderedBulkOp(
    _options?: BulkWriteOptions,
  ): UnorderedBulkOperation {
    throw new NotImplementedError();
  }
  initializeOrderedBulkOp(_options?: BulkWriteOptions): OrderedBulkOperation {
    throw new NotImplementedError();
  }
  async count(filter?: Filter<T>, options?: CountOptions): Promise<number> {
    return Number(
      await this.collection.countDocuments(
        (filter as PongoFilter<T>) ?? {},
        toCollectionOperationOptions(options),
      ),
    );
  }
  listSearchIndexes(
    options?: ListSearchIndexesOptions,
  ): ListSearchIndexesCursor;
  listSearchIndexes(
    name: string,
    options?: ListSearchIndexesOptions,
  ): ListSearchIndexesCursor;
  listSearchIndexes(
    _name?: unknown,
    _options?: unknown,
  ): ListSearchIndexesCursor {
    throw new NotImplementedError();
  }
  createSearchIndex(_description: SearchIndexDescription): Promise<string> {
    throw new NotImplementedError();
  }
  createSearchIndexes(
    _descriptions: SearchIndexDescription[],
  ): Promise<string[]> {
    throw new NotImplementedError();
  }
  dropSearchIndex(_name: string): Promise<void> {
    throw new NotImplementedError();
  }
  updateSearchIndex(_name: string, _definition: Document): Promise<void> {
    throw new NotImplementedError();
  }

  async createCollection(): Promise<void> {
    await this.collection.createCollection();
  }
  async handle(
    id: ObjectId,
    handle: DocumentHandler<T>,
    options?: HandleOptions,
  ): Promise<PongoHandleResult<T>> {
    return this.collection.handle(id.toString(), handle, options);
  }
}
