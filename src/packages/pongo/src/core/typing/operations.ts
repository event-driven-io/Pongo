import type {
  Abort,
  AnyConnection,
  AnyDatabaseComponent,
  DatabaseComponent,
  DatabaseDriverType,
  DatabaseTransaction,
  JSONSerializationOptions,
  JSONSerializer,
  MigrationHashMismatchOptions,
  MigrationTableOptions,
  MigrationDryRun,
  MigrationStyle,
  QueryResult,
  QueryResultRow,
  RunSQLMigrationsResult,
  SQLCommandOptions,
  SQLExecutor,
  SQLExplain,
  SQLQueryOptions,
  WithDatabaseTransactionFactory,
} from '@event-driven-io/dumbo';
import { SQL } from '@event-driven-io/dumbo';
import { v7 as uuid } from 'uuid';
import type { MaybePromise } from '.';
import type { CacheConfig, PongoCache, PongoTransactionCache } from '../cache';
import type { DocumentCommandHandlerInput } from '../collection';
import type {
  AnyPongoDriver,
  DistributiveOmit,
  ExtractPongoDriverOptions,
} from '../drivers';
import { ConcurrencyError, PongoError } from '../errors';
import type {
  PongoClientSchema,
  PongoCollectionComponent,
  PongoDbSchema,
} from '../schema';
import { isPosition } from '../collection/fieldPaths';

export interface PongoClient<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Database extends PongoDb<DriverType> = PongoDb<DriverType>,
> {
  driverType: DriverType;

  connect(): Promise<this>;

  close(): Promise<void>;

  db(dbName?: string, options?: PongoDbOptions): Database;

  startSession(options?: {
    defaultTransactionOptions?: PongoTransactionOptions;
    defaultTimeoutMS?: number;
  }): PongoSession<DriverType>;

  withSession<T = unknown>(
    callback: (session: PongoSession<DriverType>) => Promise<T>,
  ): Promise<T>;
  withSession<T = unknown>(
    options: {
      defaultTransactionOptions?: PongoTransactionOptions;
      defaultTimeoutMS?: number;
    },
    callback: (session: PongoSession<DriverType>) => Promise<T>,
  ): Promise<T>;
}

export type PongoClientOptions<
  DatabaseDriver extends AnyPongoDriver = AnyPongoDriver,
  SchemaDefinition extends PongoClientSchema | PongoDbSchema =
    PongoClientSchema,
> =
  ExtractPongoDriverOptions<DatabaseDriver> extends infer Options
    ? Options extends unknown
      ? {
          driver: DatabaseDriver;
          schema?:
            | {
                autoMigration?: MigrationStyle;
                ignoreMigrationHashMismatch?: boolean;
                definition?: SchemaDefinition;
              }
            | undefined;
          errors?: { throwOnOperationFailures?: boolean } | undefined;
          cache?: CacheConfig | PongoCache | undefined;
          databaseName?: string | undefined;
          defaultSchemaName?: string | undefined;
          migrationTable?: MigrationTableOptions | undefined;
        } & JSONSerializationOptions &
          DistributiveOmit<Options, 'driver'>
      : never
    : never;

export declare interface PongoTransactionOptions {
  timeoutMS?: number | undefined;
}

export interface PongoDbTransaction<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Database extends PongoDb<DriverType> = PongoDb<DriverType>,
> {
  get databaseName(): string | null;
  options: PongoTransactionOptions;
  enlistDatabase: (
    database: Database,
  ) => Promise<DatabaseTransaction<AnyConnection>>;
  commit: () => Promise<void>;
  rollback: (error?: unknown) => Promise<void>;
  get cache(): PongoTransactionCache | null;
  get sqlExecutor(): SQLExecutor;
  get isStarting(): boolean;
  get isActive(): boolean;
  get isCommitted(): boolean;
}

export interface PongoSession<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
> {
  hasEnded: boolean;
  explicit: boolean;
  defaultTransactionOptions: PongoTransactionOptions;
  defaultTimeoutMS?: number | undefined;
  transaction: PongoDbTransaction | null;

  endSession(): Promise<void>;
  incrementTransactionNumber(): void;
  inTransaction(): boolean;
  startTransaction(options?: PongoTransactionOptions): void;
  commitTransaction(): Promise<void>;
  abortTransaction(): Promise<void>;
  withTransaction<T = unknown>(
    fn: (session: PongoSession<DriverType>) => Promise<T>,
    options?: PongoTransactionOptions,
  ): Promise<T>;
}

export type PongoDBCollectionOptions<
  T extends PongoDocument,
  Payload extends PongoDocument = T,
> = {
  databaseSchemaName?: string | undefined;
  definition?: PongoCollectionComponent<T>;
  schema?: {
    versioning?: {
      upcast?: (document: Payload) => T;
      downcast?: (document: T) => Payload;
    };
  };
  errors?: { throwOnOperationFailures?: boolean };
  cache?: CacheConfig | 'disabled' | PongoCache;
};

export type PongoDbOptions = {
  cache?: CacheConfig | PongoCache;
  defaultSchemaName?: string | undefined;
  migrationTable?: MigrationTableOptions | undefined;
};

export interface PongoDatabaseSchema<
  SupportsTransactions extends boolean = boolean,
> {
  readonly component: AnyDatabaseComponent;
  sql(): string;
  print(): void;
  ensureMigrated(): Promise<void>;
  readonly migrations: ReturnType<DatabaseComponent['migrations']>;
  migrate(
    options?: PongoMigrationOptions<SupportsTransactions>,
  ): Promise<RunSQLMigrationsResult>;
  renameCollection<Document extends PongoDocument>(
    collection: PongoCollectionComponent<Document>,
    newCollectionName: string,
  ): PongoCollectionComponent<Document>;
}

export type PongoDbCapabilities<
  Explain extends SQLExplain = SQLExplain,
  SupportsTransactions extends boolean = boolean,
> = {
  explain: Explain;
  supportsTransactions: SupportsTransactions;
};

export interface PongoDb<
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Capabilities extends PongoDbCapabilities = PongoDbCapabilities,
> extends WithDatabaseTransactionFactory<AnyConnection> {
  driverType: DriverType;
  databaseName: string;
  connect(): Promise<void>;
  close(): Promise<void>;
  collection<T extends PongoDocument, Payload extends PongoDocument = T>(
    name: string,
    options?: PongoDBCollectionOptions<T, Payload>,
  ): PongoCollection<T, Capabilities['explain']>;
  collections(): ReadonlyArray<
    PongoCollection<PongoDocument, Capabilities['explain']>
  >;
  readonly schema: PongoDatabaseSchema<Capabilities['supportsTransactions']>;
  sql: {
    explain<ExplainOverride extends SQLExplain = Capabilities['explain']>(
      sql: SQL,
      options?: CollectionExplainOptions<ExplainOverride['options']>,
    ): Promise<ExplainOverride['plan']>;
    query<Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: CollectionOperationOptions & SQLQueryOptions,
    ): Promise<Result[]>;
    command<Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: CollectionOperationOptions & SQLCommandOptions,
    ): Promise<QueryResult<Result>>;
  };
}

export type AnyPongoDb = PongoDb<DatabaseDriverType>;

export type InferExplainFromPongoDb<Database extends AnyPongoDb> =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Database extends PongoDb<any, infer Capabilities>
    ? Capabilities['explain']
    : SQLExplain;

export type PongoMigrationOptions<
  SupportsTransactions extends boolean = boolean,
> = {
  session?: PongoSession | undefined;
  dryRun?: MigrationDryRun<SupportsTransactions> | undefined;
  migrationTimeoutMS?: number | undefined;
} & MigrationHashMismatchOptions;

export type CollectionOperationOptions = {
  session?: PongoSession;
  skipCache?: boolean;
  timeoutMS?: number;
  abort?: Abort;
};

export type InsertOneOptions = {
  expectedVersion?: Extract<
    ExpectedDocumentVersion,
    'DOCUMENT_DOES_NOT_EXIST' | 'NO_CONCURRENCY_CHECK'
  >;
  upsert?: boolean;
} & CollectionOperationOptions;

export type InsertManyOptions = {
  expectedVersion?: Extract<
    ExpectedDocumentVersion,
    'DOCUMENT_DOES_NOT_EXIST' | 'NO_CONCURRENCY_CHECK'
  >;
  upsert?: boolean;
} & CollectionOperationOptions;

export type UpdateOneOptions = {
  expectedVersion?: Exclude<ExpectedDocumentVersion, 'DOCUMENT_DOES_NOT_EXIST'>;
} & CollectionOperationOptions;

export type UpdateManyOptions = {
  expectedVersion?: Extract<
    ExpectedDocumentVersion,
    'DOCUMENT_EXISTS' | 'NO_CONCURRENCY_CHECK'
  >;
} & CollectionOperationOptions;

export type HandleOptions = CollectionOperationOptions;

export type BatchHandleOptions = {
  parallel?: boolean;
} & CollectionOperationOptions;

export type ReplaceOneOptions = {
  expectedVersion?: Exclude<ExpectedDocumentVersion, 'DOCUMENT_DOES_NOT_EXIST'>;
  upsert?: boolean;
} & CollectionOperationOptions;

export type DeleteOneOptions = {
  expectedVersion?: Exclude<ExpectedDocumentVersion, 'DOCUMENT_DOES_NOT_EXIST'>;
} & CollectionOperationOptions;

export type ReplaceManyOptions = {
  upsert?: boolean;
} & CollectionOperationOptions;

export type DeleteManyOptions = {
  expectedVersion?: Extract<
    ExpectedDocumentVersion,
    'DOCUMENT_EXISTS' | 'NO_CONCURRENCY_CHECK'
  >;
} & CollectionOperationOptions;

export type CollectionExplainOptions<ExplainOptions = unknown> =
  CollectionOperationOptions &
    ([ExplainOptions] extends [never]
      ? unknown
      : [ExplainOptions] extends [object]
        ? ExplainOptions
        : unknown);
export type PongoSort = { [field: string]: 1 | -1 };

export type FindOptions = {
  limit?: number;
  skip?: number;
  sort?: PongoSort;
} & CollectionOperationOptions;

export type PongoLookup = {
  from: string;
  localField: string;
  foreignField: string;
  as: string;
};

export type PongoAggregationStage =
  | { $match: PongoFilter<PongoDocument> }
  | { $lookup: PongoLookup }
  | { $sort: PongoSort }
  | { $skip: number }
  | { $limit: number };

export type AggregateOptions = CollectionOperationOptions;

export interface PongoCollection<
  T extends PongoDocument,
  Explain extends SQLExplain = SQLExplain,
> {
  readonly dbName: string;
  readonly collectionName: string;
  createCollection(options?: CollectionOperationOptions): Promise<void>;
  insertOne(
    document: OptionalUnlessRequiredId<T>,
    options?: InsertOneOptions,
  ): Promise<PongoInsertOneResult>;
  insertMany(
    documents: OptionalUnlessRequiredId<T>[],
    options?: InsertManyOptions,
  ): Promise<PongoInsertManyResult>;
  updateOne(
    filter: PongoFilter<T> | SQL,
    update: PongoUpdate<T> | SQL,
    options?: UpdateOneOptions,
  ): Promise<PongoUpdateResult>;
  replaceOne(
    filter: PongoFilter<T> | SQL,
    document: WithoutId<T>,
    options?: ReplaceOneOptions,
  ): Promise<PongoUpdateResult>;
  updateMany(
    filter: PongoFilter<T> | SQL,
    update: PongoUpdate<T> | SQL,
    options?: UpdateManyOptions,
  ): Promise<PongoUpdateManyResult>;
  deleteOne(
    filter?: PongoFilter<T> | SQL,
    options?: DeleteOneOptions,
  ): Promise<PongoDeleteResult>;
  deleteMany(
    filter?: PongoFilter<T> | SQL,
    options?: DeleteManyOptions,
  ): Promise<PongoDeleteManyResult>;
  findOne(
    filter?: PongoFilter<T> | SQL,
    options?: CollectionOperationOptions,
  ): Promise<WithIdAndVersion<T> | null>;
  find(
    filter?: PongoFilter<T> | SQL,
    options?: FindOptions,
  ): Promise<WithIdAndVersion<T>[]>;
  findOneAndDelete(
    filter: PongoFilter<T> | SQL,
    options?: DeleteOneOptions,
  ): Promise<WithIdAndVersion<T> | null>;
  findOneAndReplace(
    filter: PongoFilter<T> | SQL,
    replacement: WithoutId<T>,
    options?: ReplaceOneOptions,
  ): Promise<WithIdAndVersion<T> | null>;
  findOneAndUpdate(
    filter: PongoFilter<T> | SQL,
    update: PongoUpdate<T> | SQL,
    options?: UpdateOneOptions,
  ): Promise<WithIdAndVersion<T> | null>;
  countDocuments(
    filter?: PongoFilter<T> | SQL,
    options?: CollectionOperationOptions,
  ): Promise<number | bigint>;
  aggregate<Result extends PongoDocument = PongoDocument>(
    pipeline: PongoAggregationStage[],
    options?: AggregateOptions,
  ): Promise<WithIdAndVersion<Result>[]>;
  drop(options?: CollectionOperationOptions): Promise<boolean>;
  rename(
    newName: string,
    options?: CollectionOperationOptions,
  ): Promise<PongoCollection<T, Explain>>;
  handle(
    id: string | DocumentCommandHandlerInput,
    handle: DocumentHandler<T>,
    options?: HandleOptions,
  ): Promise<PongoHandleResult<T>>;
  handle(
    id: string[] | DocumentCommandHandlerInput[],
    handle: DocumentHandler<T>,
    options?: BatchHandleOptions,
  ): Promise<PongoHandleResult<T>[]>;
  replaceMany(
    documents: Array<WithIdAndVersion<T>> | Array<WithId<T>>,
    options?: ReplaceManyOptions,
  ): Promise<PongoReplaceManyResult>;
  readonly schema: Readonly<{
    component: PongoCollectionComponent;
    /** @deprecated Use `db.schema.migrate()`, which migrates the whole database. */
    migrate(options?: PongoMigrationOptions): Promise<RunSQLMigrationsResult>;
  }>;
  close: () => MaybePromise<void>;
  sql: {
    explain<ExplainOverride extends SQLExplain = Explain>(
      sql: SQL,
      options?: CollectionExplainOptions<ExplainOverride['options']>,
    ): Promise<ExplainOverride['plan']>;
    query<Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: CollectionOperationOptions,
    ): Promise<Result[]>;
    command<Result extends QueryResultRow = QueryResultRow>(
      sql: SQL,
      options?: CollectionOperationOptions,
    ): Promise<QueryResult<Result>>;
  };
}

export type ObjectId = string & { __brandId: 'ObjectId' };
export const ObjectId = (value?: string) => value ?? uuid();

export type HasId = { _id: string };

export declare type InferIdType<TSchema> = TSchema extends {
  _id: infer IdType;
}
  ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Record<any, never> extends IdType
    ? never
    : IdType
  : TSchema extends {
        _id?: infer IdType;
      }
    ? unknown extends IdType
      ? ObjectId
      : IdType
    : ObjectId;

/** TypeScript Omit (Exclude to be specific) does not work for objects with an "any" indexed type, and breaks discriminated unions @public */
export declare type EnhancedOmit<TRecordOrUnion, KeyUnion> =
  string extends keyof TRecordOrUnion
    ? TRecordOrUnion
    : // eslint-disable-next-line @typescript-eslint/no-explicit-any
      TRecordOrUnion extends any
      ? Pick<TRecordOrUnion, Exclude<keyof TRecordOrUnion, KeyUnion>>
      : never;

export declare type OptionalUnlessRequiredId<TSchema> = TSchema extends {
  _id: string | ObjectId;
}
  ? TSchema
  : OptionalId<TSchema>;

export declare type OptionalUnlessRequiredVersion<TSchema> = TSchema extends {
  _version: bigint;
}
  ? TSchema
  : OptionalVersion<TSchema>;

export declare type OptionalUnlessRequiredIdAndVersion<TSchema> =
  OptionalUnlessRequiredId<TSchema> & OptionalUnlessRequiredVersion<TSchema>;

export declare type WithId<TSchema> = TSchema & {
  _id: string | ObjectId;
};
export type WithoutId<T> = Omit<T, '_id'>;

export declare type WithVersion<TSchema> = TSchema & {
  _version: bigint;
};
export type WithoutVersion<T> = Omit<T, '_version'>;

export type WithIdAndVersion<T> = WithId<T> & WithVersion<T>;
export type WithoutIdAndVersion<T> = WithoutId<WithoutVersion<T>>;

/** @public */
export declare type RegExpOrString<T> = T extends string ? RegExp | T : T;

export declare interface Document {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

export declare type OptionalId<TSchema> = EnhancedOmit<TSchema, '_id'> & {
  _id?: string | ObjectId;
};
export declare type OptionalVersion<TSchema> = EnhancedOmit<
  TSchema,
  '_version'
> & {
  _version?: bigint;
};

export declare interface ObjectIdLike {
  __id?: string | ObjectId;
}

export declare type NonObjectIdLikeDocument = {
  [key in keyof ObjectIdLike]?: never;
} & Document;

export declare type AlternativeType<T> =
  T extends ReadonlyArray<infer U> ? T | RegExpOrString<U> : RegExpOrString<T>;

export declare type Condition<T> =
  AlternativeType<T> | PongoFilterOperator<AlternativeType<T>>;

export declare interface RootFilterOperators<TSchema> extends Document {
  $and?: PongoFilter<TSchema>[];
  $nor?: PongoFilter<TSchema>[];
  $or?: PongoFilter<TSchema>[];
  $text?: {
    $search: string;
    $language?: string;
    $caseSensitive?: boolean;
    $diacriticSensitive?: boolean;
  };
  $where?: string | ((this: TSchema) => boolean);
  $comment?: string | Document;
}

export declare type PongoFilter<TSchema> =
  | ({
      [P in keyof WithId<TSchema>]?: Condition<WithId<TSchema>[P]>;
    } & Pick<RootFilterOperators<WithId<TSchema>>, '$and' | '$nor' | '$or'>)
  | (HasId &
      Pick<RootFilterOperators<WithId<TSchema>>, '$and' | '$nor' | '$or'>);

export declare interface PongoFilterOperator<
  TValue,
> extends NonObjectIdLikeDocument {
  $eq?: TValue;
  $gt?: TValue;
  $gte?: TValue;
  $lt?: TValue;
  $lte?: TValue;
  $ne?: TValue;
  $in?: TValue[];
  $nin?: TValue[];
  // $eq?: TValue;
  // $gt?: TValue;
  // $gte?: TValue;
  // $in?: ReadonlyArray<TValue>;
  // $lt?: TValue;
  // $lte?: TValue;
  // $ne?: TValue;
  // $nin?: ReadonlyArray<TValue>;
  // $not?: TValue extends string ? FilterOperators<TValue> | RegExp : FilterOperators<TValue>;
  // /**
  //  * When `true`, `$exists` matches the documents that contain the field,
  //  * including documents where the field value is null.
  //  */
  // $exists?: boolean;
  // $type?: BSONType | BSONTypeAlias;
  // $expr?: Record<string, any>;
  // $jsonSchema?: Record<string, any>;
  // $mod?: TValue extends number ? [number, number] : never;
  // $regex?: TValue extends string ? RegExp | BSONRegExp | string : never;
  // $options?: TValue extends string ? string : never;
  // $geoIntersects?: {
  //     $geometry: Document;
  // };
  // $geoWithin?: Document;
  // $near?: Document;
  // $nearSphere?: Document;
  // $maxDistance?: number;
  // $all?: ReadonlyArray<any>;
  // $elemMatch?: Document;
  // $size?: TValue extends ReadonlyArray<any> ? number : never;
  // $bitsAllClear?: BitwiseFilter;
  // $bitsAllSet?: BitwiseFilter;
  // $bitsAnyClear?: BitwiseFilter;
  // $bitsAnySet?: BitwiseFilter;
  // $rand?: Record<string, never>;
}

export type $set<T> = Partial<T>;
export type $unset<T> = { [P in keyof T]?: '' };
export type $inc<T> = { [P in keyof T]?: number | bigint };
export type $push<T> = { [P in keyof T]?: T[P] };

export type ExpectedDocumentVersionGeneral =
  'DOCUMENT_EXISTS' | 'DOCUMENT_DOES_NOT_EXIST' | 'NO_CONCURRENCY_CHECK';

export type ExpectedDocumentVersionValue = bigint & { __brand: 'sql' };

export type ExpectedDocumentVersion =
  (bigint & { __brand: 'sql' }) | bigint | ExpectedDocumentVersionGeneral;

export const DOCUMENT_EXISTS =
  'DOCUMENT_EXISTS' as ExpectedDocumentVersionGeneral;
export const DOCUMENT_DOES_NOT_EXIST =
  'DOCUMENT_DOES_NOT_EXIST' as ExpectedDocumentVersionGeneral;
export const NO_CONCURRENCY_CHECK =
  'NO_CONCURRENCY_CHECK' as ExpectedDocumentVersionGeneral;

export const isGeneralExpectedDocumentVersion = (
  version: ExpectedDocumentVersion,
): version is ExpectedDocumentVersionGeneral =>
  version === 'DOCUMENT_DOES_NOT_EXIST' ||
  version === 'DOCUMENT_EXISTS' ||
  version === 'NO_CONCURRENCY_CHECK';

export const expectedVersionValue = (
  version: ExpectedDocumentVersion | undefined,
): ExpectedDocumentVersionValue | null =>
  version === undefined || isGeneralExpectedDocumentVersion(version)
    ? null
    : (version as ExpectedDocumentVersionValue);

export type ExpectedVersionPredicate =
  { operator: 'none' } | { operator: '='; value: bigint };

export const expectedVersionPredicate = (
  version: ExpectedDocumentVersion | undefined,
): ExpectedVersionPredicate => {
  if (version === undefined) return { operator: 'none' };
  if (isGeneralExpectedDocumentVersion(version)) {
    // DOCUMENT_EXISTS and NO_CONCURRENCY_CHECK accept a write against any
    // existing row; existence is enforced by the row match, not by a version.
    return version === DOCUMENT_DOES_NOT_EXIST
      ? { operator: '=', value: 0n }
      : { operator: 'none' };
  }
  return { operator: '=', value: version };
};

export const expectedVersion = (
  version: number | bigint | string | undefined | null,
): ExpectedDocumentVersion => {
  return version ? BigInt(version) : NO_CONCURRENCY_CHECK;
};

export type PongoUpdate<T> = {
  $set?: Partial<T>;
  $unset?: $unset<T>;
  $inc?: $inc<T>;
  $push?: $push<T>;
};

export type ArrayParentChange = {
  parent: string;
  padTo: number;
  unset: string[];
};

export const arrayParentsChangedByPosition = <T>(
  update: PongoUpdate<T>,
): ArrayParentChange[] => {
  const parents = new Map<string, ArrayParentChange>();
  const parentOf = (parent: string) => {
    const change = parents.get(parent) ?? { parent, padTo: 0, unset: [] };
    parents.set(parent, change);
    return change;
  };

  for (const path of [update.$set, update.$inc, update.$push].flatMap(
    (fields) => Object.keys(fields ?? {}),
  )) {
    const segments = SQL.json.pathParts(path);
    segments.forEach((segment, index) => {
      if (index === 0 || !isPosition(segment)) return;
      const change = parentOf(segments.slice(0, index).join('.'));
      change.padTo = Math.max(change.padTo, Number(segment));
    });
  }

  for (const path of Object.keys(update.$unset ?? {})) {
    const segments = SQL.json.pathParts(path);
    const last = segments.at(-1)!;
    if (segments.length > 1 && isPosition(last))
      parentOf(segments.slice(0, -1).join('.')).unset.push(last);
  }

  return [...parents.values()];
};

export const assertUpdatePathsDoNotConflict = <T>(
  update: PongoUpdate<T>,
): void => {
  const paths = [update.$set, update.$unset, update.$inc, update.$push].flatMap(
    (fields) => Object.keys(fields ?? {}),
  );
  paths.forEach((path, index) => {
    const conflict = paths
      .slice(0, index)
      .find(
        (other) =>
          other === path ||
          other.startsWith(`${path}.`) ||
          path.startsWith(`${other}.`),
      );
    if (conflict !== undefined)
      throw new PongoError(
        `Updating the path '${path}' would create a conflict at '${conflict.length < path.length ? conflict : path}'`,
      );
  });
};

export type OperationResult = {
  acknowledged: boolean;
  successful: boolean;

  assertSuccessful: (errorMessage?: string) => void;
};

export const operationResult = <T extends OperationResult>(
  result: Omit<T, 'assertSuccess' | 'acknowledged' | 'assertSuccessful'>,
  options: {
    operationName: string;
    collectionName: string;
    serializer: JSONSerializer;
    errors?: { throwOnOperationFailures?: boolean } | undefined;
  },
): T => {
  const operationResult: T = {
    ...result,
    acknowledged: true,
    successful: result.successful,
    assertSuccessful: (errorMessage?: string) => {
      const { successful } = result;
      const { operationName, collectionName } = options;

      if (!successful)
        throw new ConcurrencyError(
          errorMessage ??
            `${operationName} on ${collectionName} failed. Expected document state does not match current one! Result: ${options.serializer.serialize(result)}!`,
        );
    },
  } as T;

  if (options.errors?.throwOnOperationFailures)
    operationResult.assertSuccessful();

  return operationResult;
};

export interface PongoInsertOneResult extends OperationResult {
  insertedId: string | null;
  nextExpectedVersion: bigint;
}

export interface PongoInsertManyResult extends OperationResult {
  insertedIds: string[];
  insertedCount: number;
}

export interface PongoUpdateResult extends OperationResult {
  matchedCount: number | bigint;
  modifiedCount: number | bigint;
  upsertedId: string | null;
  upsertedCount: number;
  nextExpectedVersion: bigint;
}

export interface PongoUpdateManyResult extends OperationResult {
  matchedCount: number;
  modifiedCount: number;
}

export interface PongoDeleteResult extends OperationResult {
  matchedCount: number | bigint;
  deletedCount: number | bigint;
}

export interface PongoDeleteManyResult extends OperationResult {
  matchedCount: number;
  deletedCount: number;
}

export interface PongoReplaceManyResult extends OperationResult {
  modifiedCount: number;
  matchedCount: number;
  modifiedIds: string[];
  upsertedCount: number;
  upsertedIds: string[];
  conflictIds: string[];
  nextExpectedVersions: Map<string, bigint>;
}

export type PongoHandleResult<T> =
  | (PongoInsertOneResult & { document: T })
  | (PongoUpdateResult & { document: T })
  | (PongoDeleteResult & { document: null })
  | (OperationResult & { document: null });

export type PongoDocument = Record<string, unknown>;

export type DocumentHandler<T extends PongoDocument> =
  | ((document: T | null, id: string) => T | null)
  | ((document: T | null, id: string) => Promise<T | null>);
