import {
  databaseComponent,
  dumboSchema,
  isDefaultDatabaseSchema,
  isTableComponent,
  jsonDocumentIndexTarget,
  jsonPathIndexTarget,
  SQL,
  type AnyColumnSchemaComponent,
  type AnyDatabaseComponent,
  type AnyDatabaseSchemaComponent,
  type DatabaseComponent,
  type DatabaseDriverType,
  type DatabaseExtensions,
  type DatabaseSchemaComponent,
  type DatabaseTables,
  type IndexComponent,
  type IndexSQLContext,
  type SchemaExtensions,
  type SQLExplain,
  type SQLObjectName,
  type SQL as SQLStatement,
  type TableComponent,
  type TableRelationships,
  type TableRowType,
} from '@event-driven-io/dumbo';
import {
  objectEntries,
  type InferExplainFromPongoDb,
  type PongoClient,
  type PongoCollection,
  type PongoDb,
  type PongoDbCapabilities,
  type PongoDocument,
} from '../typing';
import { PongoError } from '../errors';

/* @__NO_SIDE_EFFECTS__ */
const withProps = <Target extends object, Props extends object>(
  target: Target,
  props: Props,
): Target & Props => Object.assign(target, props);

type EmptyComponentRecord = Readonly<Record<never, never>>;

export type PongoIndexComponent<Name extends string = string> = IndexComponent<
  Name,
  readonly ['data'],
  'pongo_index'
>;

export type PongoCollectionIndex = PongoIndexComponent;
export type PongoCollectionIndexSQLContext = IndexSQLContext;
export type PongoCollectionIndexes = Readonly<
  Record<string, PongoIndexComponent>
>;

const pongoCollectionColumns = <Document extends PongoDocument>() => {
  const { column } = dumboSchema;
  const { BigInteger, Boolean, JSON, Text, Timestamptz } = SQL.column.type;

  return {
    _id: column('_id', Text, {
      primaryKey: true,
      notNull: true,
    }),
    data: column('data', JSON<Document>(), {
      notNull: true,
    }),
    metadata: column('metadata', JSON<Record<string, unknown>>(), {
      notNull: true,
      default: SQL.literal('{}'),
    }),
    _version: column('_version', BigInteger, {
      notNull: true,
      default: 1n,
    }),
    _partition: column('_partition', Text, {
      notNull: true,
      default: 'png_global',
    }),
    _archived: column('_archived', Boolean, {
      notNull: true,
      default: false,
    }),
    _created: column('_created', Timestamptz, {
      notNull: true,
      default: SQL.plain('CURRENT_TIMESTAMP'),
    }),
    _updated: column('_updated', Timestamptz, {
      notNull: true,
      default: SQL.plain('CURRENT_TIMESTAMP'),
    }),
  } satisfies Record<string, AnyColumnSchemaComponent>;
};

export type PongoCollectionColumns<Document extends PongoDocument> = ReturnType<
  typeof pongoCollectionColumns<Document>
>;

const pongoCollectionTable = <
  Document extends PongoDocument,
  const Name extends string,
  const Indexes extends PongoCollectionIndexes,
>(
  name: Name,
  options: Readonly<{
    indexes?: Indexes;
  }>,
): TableComponent<
  PongoCollectionColumns<Document>,
  Name,
  Indexes,
  TableRelationships<keyof PongoCollectionColumns<Document>>,
  'pongo_collection'
> =>
  dumboSchema.table(name, {
    columns: pongoCollectionColumns<Document>(),
    ...options,
    kind: 'pongo_collection',
    primaryKey: ['_id'],
  });

export type PongoCollectionComponent<
  Document extends PongoDocument = PongoDocument,
  Name extends string = string,
  Indexes extends PongoCollectionIndexes = PongoCollectionIndexes,
> = TableComponent<
  PongoCollectionColumns<Document>,
  Name,
  Indexes,
  TableRelationships<keyof PongoCollectionColumns<Document>>,
  'pongo_collection'
>;

export type PongoSchemaComponent<
  Collections extends Readonly<Record<string, PongoCollectionComponent>> =
    Readonly<Record<string, PongoCollectionComponent>>,
  Name extends string = string,
  Extensions extends SchemaExtensions = SchemaExtensions,
> = DatabaseSchemaComponent<Collections, Name, Extensions>;

export type PongoDatabaseCollections = Readonly<
  Record<string, PongoCollectionComponent>
>;

export type PongoDatabaseSchemas = Readonly<
  Record<string, AnyDatabaseSchemaComponent>
>;

export type PongoDatabaseDefinition<
  Collections extends PongoDatabaseCollections = PongoDatabaseCollections,
  Schemas extends PongoDatabaseSchemas = PongoDatabaseSchemas,
> =
  | Readonly<{
      collections: Collections;
      schemas?: never;
    }>
  | Readonly<{
      collections?: never;
      schemas: Schemas;
    }>;

export type PongoDbSchema = AnyDatabaseComponent;

export interface PongoClientSchema<
  Databases extends Readonly<Record<string, PongoDbSchema>> = Readonly<
    Record<string, PongoDbSchema>
  >,
> {
  dbs: Databases;
}

type PongoDatabaseSchemaKey<T extends PongoDbSchema> =
  T['databaseName'] extends string ? T['databaseName'] : string;

export type PongoClientSchemaFromDefinition<T> = T extends PongoClientSchema
  ? T
  : T extends PongoDbSchema
    ? PongoClientSchema<{ [Key in PongoDatabaseSchemaKey<T>]: T }>
    : PongoClientSchema;

type DocumentOf<Collection extends PongoCollectionComponent> =
  TableRowType<Collection> extends {
    data: infer Document extends PongoDocument;
  }
    ? Document
    : PongoDocument;

export type CollectionsMap<
  Tables extends DatabaseTables,
  Excluded extends PropertyKey = never,
  Explain extends SQLExplain = SQLExplain,
> = {
  [
    Key in keyof Tables as Tables[Key] extends PongoCollectionComponent
      ? Exclude<Key, Excluded>
      : never
  ]: Tables[Key] extends PongoCollectionComponent
    ? PongoCollection<DocumentOf<Tables[Key]>, Explain>
    : never;
};

type HasPongoCollections<Tables extends DatabaseTables> = [
  keyof CollectionsMap<Tables>,
] extends [never]
  ? false
  : true;

export type PongoSchemaCollectionsMap<
  Schemas extends AnyDatabaseComponent['schemas'],
  Explain extends SQLExplain = SQLExplain,
> = {
  [
    Key in keyof Schemas as HasPongoCollections<
      Schemas[Key]['tables']
    > extends true
      ? Exclude<Key, keyof PongoDb>
      : never
  ]: CollectionsMap<Schemas[Key]['tables'], never, Explain>;
};

export type PongoDbWithSchema<
  Definition extends PongoDbSchema,
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Explain extends SQLExplain = SQLExplain,
> = PongoDb<DriverType, PongoDbCapabilities<Explain>> &
  CollectionsMap<Definition['tables'], keyof PongoDb, Explain> &
  PongoSchemaCollectionsMap<Definition['schemas'], Explain>;

export type DBsMap<
  Databases extends Readonly<Record<string, PongoDbSchema>>,
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Database extends PongoDb<DriverType> = PongoDb<DriverType>,
> = {
  [Key in keyof Databases]: PongoDbWithSchema<
    Databases[Key],
    DriverType,
    InferExplainFromPongoDb<Database>
  > &
    Database;
};

export type PongoClientWithSchema<
  Schema extends PongoClientSchema,
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Database extends PongoDb<DriverType> = PongoDb<DriverType>,
> = DBsMap<Schema['dbs'], DriverType, Database> &
  PongoClient<DriverType, Database>;

export type PongoCollation = Readonly<{ locale: 'simple' | (string & {}) }>;

export type PongoIndexOptions = Readonly<{
  dropIfExists?: boolean | undefined;
}> &
  (
    | Readonly<{
        type?: 'string' | undefined;
        collation?: PongoCollation | undefined;
      }>
    | Readonly<{ type: 'number' }>
  );

const collationFor = ({ locale }: PongoCollation) =>
  locale === 'simple' ? SQL.collation.Binary : SQL.collation.Locale(locale);

const pongoIndex = <
  const Name extends string,
  const Path extends string | readonly string[],
>(
  name: SQLObjectName<Name>,
  path: Path,
  unique: boolean,
  options: PongoIndexOptions = {},
): PongoIndexComponent<Name> =>
  dumboSchema.index(name, ['data'] as const, {
    kind: 'pongo_index',
    indexTargetNames: typeof path === 'string' ? [path] : path,
    unique,
    dropIfExists: options.dropIfExists,
    target: jsonPathIndexTarget(
      'data',
      path,
      options.type === 'number'
        ? { type: SQL.column.type.JSONB() }
        : {
            collation: collationFor(options.collation ?? { locale: 'simple' }),
          },
    ),
  });

const pongoUniqueIndex = <
  const Name extends string,
  const Path extends string | readonly string[],
>(
  name: SQLObjectName<Name>,
  path: Path,
  options?: PongoIndexOptions,
): PongoIndexComponent<Name> => pongoIndex(name, path, true, options);

const pongoDocumentIndex = <const Name extends string>(
  name: SQLObjectName<Name>,
): PongoIndexComponent<Name> =>
  dumboSchema.index(name, ['data'] as const, {
    kind: 'pongo_index',
    indexTargetNames: ['data'],
    target: jsonDocumentIndexTarget('data'),
  });

const pongoCustomSQLIndex = <const Name extends string>(
  name: SQLObjectName<Name>,
  sql: (context: PongoCollectionIndexSQLContext) => SQLStatement,
): PongoIndexComponent<Name> =>
  dumboSchema.index(name, ['data'] as const, {
    kind: 'pongo_index',
    indexTargetNames: ['data'],
    sql,
  });

const pongoCollection = <
  Document extends PongoDocument,
  const Name extends string = string,
  const Indexes extends PongoCollectionIndexes = PongoCollectionIndexes,
>(
  name: SQLObjectName<Name>,
  options: Readonly<{
    indexes?: Indexes;
  }> = {},
): PongoCollectionComponent<Document, Name, Indexes> => {
  const collection = pongoCollectionTable<Document, Name, Indexes>(
    name,
    options,
  );
  return Object.freeze({
    ...collection,
  });
};

const pongoCollectionFactory = withProps(pongoCollection, {
  from: (collectionNames: string[]): Record<string, PongoCollectionComponent> =>
    Object.fromEntries(
      collectionNames.map((name) => [name, pongoCollection(name)]),
    ),
});

const pongoDatabaseSchema = <
  const Collections extends Readonly<Record<string, PongoCollectionComponent>>,
  const Name extends string,
  const Extensions extends SchemaExtensions = EmptyComponentRecord,
>(
  name: SQLObjectName<Name>,
  collections: Collections,
  extensions?: Extensions,
): PongoSchemaComponent<Collections, Name, Extensions> =>
  dumboSchema.schema(name, collections, extensions);

function pongoDatabase<
  const Collections extends PongoDatabaseCollections = EmptyComponentRecord,
  const Schemas extends PongoDatabaseSchemas = EmptyComponentRecord,
  const Extensions extends DatabaseExtensions = EmptyComponentRecord,
>(
  definition: PongoDatabaseDefinition<Collections, Schemas>,
  extensions?: Extensions,
): DatabaseComponent<undefined, Collections, Schemas, Extensions>;
function pongoDatabase<
  const Name extends string,
  const Collections extends PongoDatabaseCollections = EmptyComponentRecord,
  const Schemas extends PongoDatabaseSchemas = EmptyComponentRecord,
  const Extensions extends DatabaseExtensions = EmptyComponentRecord,
>(
  name: Name,
  definition: PongoDatabaseDefinition<Collections, Schemas>,
  extensions?: Extensions,
): DatabaseComponent<Name, Collections, Schemas, Extensions>;
function pongoDatabase(
  nameOrDefinition: string | PongoDatabaseDefinition,
  definitionOrExtensions?: PongoDatabaseDefinition | DatabaseExtensions,
  extensions?: DatabaseExtensions,
): AnyDatabaseComponent {
  const databaseName =
    typeof nameOrDefinition === 'string' ? nameOrDefinition : undefined;
  const definition =
    typeof nameOrDefinition === 'string'
      ? (definitionOrExtensions as PongoDatabaseDefinition | undefined)
      : nameOrDefinition;
  const databaseExtensions =
    typeof nameOrDefinition === 'string'
      ? extensions
      : (definitionOrExtensions as DatabaseExtensions | undefined);

  if (definition === undefined) {
    throw new PongoError('You need to provide a database declaration');
  }

  const hasCollections = definition.collections !== undefined;
  const hasSchemas = definition.schemas !== undefined;
  if (hasCollections === hasSchemas) {
    throw new PongoError(
      'A Pongo database declaration must contain exactly one of collections or schemas',
    );
  }

  return hasCollections
    ? databaseComponent({
        databaseName,
        tables: definition.collections,
        extensions: databaseExtensions,
      })
    : databaseComponent({
        databaseName,
        schemas: definition.schemas,
        extensions: databaseExtensions,
      });
}

const pongoDatabaseFactory = withProps(pongoDatabase, {
  from: (
    databaseName: string | undefined,
    collections: ReadonlyArray<string | PongoCollectionSchemaMetadata>,
  ): AnyDatabaseComponent => {
    const placed = collections.map((collection) =>
      typeof collection === 'string' ? { name: collection } : collection,
    );

    const collectionsIn = (databaseSchemaName: string) =>
      pongoCollectionFactory.from(
        placed
          .filter(
            (collection) =>
              collection.databaseSchemaName === databaseSchemaName,
          )
          .map(({ name }) => name),
      );

    const inDefaultSchema = placed
      .filter(({ databaseSchemaName }) =>
        isDefaultDatabaseSchema(databaseSchemaName),
      )
      .map(({ name }) => name);

    const databaseSchemaNames = [
      ...new Set(
        placed
          .map(({ databaseSchemaName }) => databaseSchemaName)
          .filter((name): name is string => !isDefaultDatabaseSchema(name)),
      ),
    ];

    const definition = {
      collections: pongoCollectionFactory.from(inDefaultSchema),
    };

    return databaseSchemaNames.reduce<AnyDatabaseComponent>(
      (database, databaseSchemaName) =>
        database.withTable(
          collectionsIn(databaseSchemaName),
          databaseSchemaName,
        ),
      databaseName === undefined
        ? pongoDatabase(definition)
        : pongoDatabase(databaseName, definition),
    );
  },
});

const pongoClientSchema = <
  const Databases extends Readonly<Record<string, PongoDbSchema>>,
>(
  dbs: Databases,
): PongoClientSchema<Databases> => ({ dbs });

const pongoIndexFactory = withProps(
  <const Name extends string, const Path extends string | readonly string[]>(
    name: SQLObjectName<Name>,
    path: Path,
    options?: PongoIndexOptions,
  ) => pongoIndex(name, path, false, options),
  {
    unique: pongoUniqueIndex,
    json: pongoDocumentIndex,
    custom: pongoCustomSQLIndex,
  },
);

export const pongoSchema = {
  client: pongoClientSchema,
  db: pongoDatabaseFactory,
  schema: pongoDatabaseSchema,
  collection: pongoCollectionFactory,
  index: pongoIndexFactory,
};

export const isPongoCollectionComponent = (
  value: unknown,
): value is PongoCollectionComponent =>
  isTableComponent(value) && value.kind === 'pongo_collection';

export type PongoCollectionSchemaMetadata = {
  name: string;
  databaseSchemaName?: string | undefined;
};

export type PongoDbSchemaMetadata = {
  name?: string | undefined;
  collections: PongoCollectionSchemaMetadata[];
};

export type PongoClientSchemaMetadata = {
  databases: PongoDbSchemaMetadata[];
  database: (name?: string) => PongoDbSchemaMetadata | undefined;
};

export const toDbSchemaMetadata = (
  schema: PongoDbSchema,
): PongoDbSchemaMetadata => ({
  name: schema.databaseName,
  collections: Object.values(schema.schemas).flatMap((databaseSchema) =>
    Object.values(databaseSchema.tables)
      .filter(isPongoCollectionComponent)
      .map((collection) => ({
        name: collection.tableName,
        databaseSchemaName: databaseSchema.schemaName,
      })),
  ),
});

export const toClientSchemaMetadata = (
  schema: PongoClientSchema,
): PongoClientSchemaMetadata => {
  const databases = objectEntries(schema.dbs).map(([, database]) =>
    toDbSchemaMetadata(database),
  );

  return {
    databases,
    database: (name) => databases.find((db) => db.name === name),
  };
};

export interface PongoSchemaConfig<
  TypedClientSchema extends PongoClientSchema = PongoClientSchema,
> {
  schema: TypedClientSchema;
}
