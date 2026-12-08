import type { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import {
  DefaultDatabaseSchemaName,
  schemaComponentMigrator,
  type DatabaseDriverType,
  type Dumbo,
  type MigrationStyle,
  type MigratorOptions,
  type MigrationTableOptions,
  type QueryResult,
  type QueryResultRow,
  type SQLCommandOptions,
  type SQLMigration,
  type SQLQueryOptions,
} from '@event-driven-io/dumbo';
import { pongoCache, type CacheConfig, type PongoCache } from '../cache';
import {
  enlistIntoTransactionIfActive,
  pongoCollection,
  timeoutMSOf,
  transactionExecutorOrDefault,
  type PongoCollectionSQLBuilder,
} from '../collection';
import type { PongoNestedTransactionOptions } from '../pongoTransaction';
import type { PongoCollectionComponent, PongoDbSchema } from '../schema';
import type {
  AnyPongoDb,
  CollectionOperationOptions,
  PongoDb,
  PongoMigrationOptions,
} from '../typing';
import { PongoDatabaseComponent } from './pongoDatabaseComponent';

type PongoTransactionOptionsFor<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  DumboType extends Dumbo<DatabaseDriverType, any>,
> =
  NonNullable<
    Parameters<DumboType['transaction']>[0]
  > extends PongoNestedTransactionOptions
    ? NonNullable<Parameters<DumboType['transaction']>[0]>
    : PongoNestedTransactionOptions;

export type PongoDatabaseOptions<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  DumboType extends Dumbo<DatabaseDriverType, any> = Dumbo<
    DatabaseDriverType,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >,
  Definition extends PongoDbSchema = PongoDbSchema,
> = {
  databaseName: string;
  pool: DumboType;
  serializer: JSONSerializer;
  defaultSchemaName?: string | undefined;
  sqlBuilderFor: (
    collection: PongoCollectionComponent,
  ) => PongoCollectionSQLBuilder;
  migrationsFor?: (component: PongoDbSchema) => ReadonlyArray<SQLMigration>;
  migrationTable?: MigrationTableOptions | undefined;
  migrationOptions?: MigratorOptions | undefined;
  schema?:
    | {
        autoMigration?: MigrationStyle;
        ignoreMigrationHashMismatch?: boolean;
        definition?: Definition;
      }
    | undefined;
  errors?: { throwOnOperationFailures?: boolean } | undefined;
  cache?: CacheConfig | 'disabled' | PongoCache | undefined;
  transactionOptions?: PongoTransactionOptionsFor<DumboType> | undefined;
};

export const PongoDatabase = <
  Database extends AnyPongoDb = AnyPongoDb,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  DumboType extends Dumbo<Database['driverType'], any> = Dumbo<
    Database['driverType'],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >,
>(
  options: PongoDatabaseOptions<DumboType>,
): Database => {
  const { databaseName, pool, cache: cacheOptions, serializer } = options;
  const migrationsFor = options.migrationsFor;
  const defaultSchemaName: string =
    options.defaultSchemaName ?? DefaultDatabaseSchemaName;

  const cache =
    cacheOptions === 'disabled' || cacheOptions === undefined
      ? 'disabled'
      : pongoCache(cacheOptions);
  const command = async <Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: CollectionOperationOptions & SQLCommandOptions,
  ) => {
    await ensureSchema(options);
    return (
      await transactionExecutorOrDefault(db, options, pool.execute)
    ).command<Result>(sql, options);
  };

  const query = async <T extends QueryResultRow>(
    sql: SQL,
    options?: CollectionOperationOptions & SQLQueryOptions,
  ) => {
    await ensureSchema(options);
    return (
      await transactionExecutorOrDefault(db, options, pool.execute)
    ).query<T>(sql, options);
  };

  const driverType = pool.driverType as Database['driverType'];
  const defaultTransactionOptions = options.transactionOptions;
  const pongoTransactionOptions = (
    transactionOptions?: PongoTransactionOptionsFor<DumboType>,
  ): PongoTransactionOptionsFor<DumboType> => {
    const nestedTransactionOptions = transactionOptions as
      PongoNestedTransactionOptions | undefined;
    const nestedDefaultTransactionOptions = defaultTransactionOptions as
      PongoNestedTransactionOptions | undefined;
    const allowNestedTransactions: boolean =
      nestedTransactionOptions?.allowNestedTransactions ??
      nestedDefaultTransactionOptions?.allowNestedTransactions ??
      true;

    return {
      ...(defaultTransactionOptions ?? {}),
      allowNestedTransactions,
      ...(transactionOptions ?? {}),
    };
  };

  const databaseComponent = PongoDatabaseComponent({
    component: options.schema?.definition,
    defaultSchemaName,
    createMigrator: (component) =>
      schemaComponentMigrator({
        ...options.migrationOptions,
        ...(options.schema?.ignoreMigrationHashMismatch === undefined
          ? {}
          : {
              ignoreMigrationHashMismatch:
                options.schema.ignoreMigrationHashMismatch,
            }),
        pool,
        component:
          migrationsFor === undefined
            ? component
            : {
                ...component,
                migrations: () => migrationsFor(component),
              },
        migrationTable: options.migrationTable,
      }),
    createCollection: (component, collectionOptions) => {
      const collectionRuntimeSchema = collectionOptions?.schema;

      return pongoCollection({
        db,
        pool,
        ensureSchema,
        component,
        sqlBuilderFor: options.sqlBuilderFor,
        schema: { ...options.schema, ...collectionRuntimeSchema },
        serializer,
        errors: { ...options.errors, ...collectionOptions?.errors },
        cache:
          collectionOptions?.cache !== undefined
            ? collectionOptions.cache
            : cache,
      });
    },
  });

  const ensureSchema = async (
    operationOptions?: CollectionOperationOptions,
  ) => {
    const autoMigration = options.schema?.autoMigration ?? 'CreateOrUpdate';
    if (autoMigration === 'None') return;

    const { migrator } = databaseComponent;
    const migrationOptions = {
      migrationTimeoutMS: timeoutMSOf(operationOptions),
    };
    await (autoMigration === 'EnsureMigrated'
      ? migrator.ensureMigrated(migrationOptions)
      : migrator.migrate(migrationOptions));
  };

  const migrate = async ({
    session,
    ...migrationOptions
  }: PongoMigrationOptions = {}) =>
    databaseComponent.migrator.migrate({
      ...migrationOptions,
      execute: (await enlistIntoTransactionIfActive(db, { session }))?.execute,
    });

  const core: PongoDb<Database['driverType']> = {
    driverType,
    databaseName,
    connect: () => Promise.resolve(),
    close: async () => {
      await Promise.allSettled([
        pool.close(),
        cache !== 'disabled' ? cache.close() : Promise.resolve(),
        ...databaseComponent
          .collections()
          .map((collection) => collection.close()),
      ]);
    },

    collections: databaseComponent.collections,
    collection: databaseComponent.collection,
    transaction: (transactionOptions) =>
      pool.transaction(
        pongoTransactionOptions(
          transactionOptions as
            PongoTransactionOptionsFor<DumboType> | undefined,
        ),
      ),
    withTransaction: (handle, transactionOptions) =>
      pool.withTransaction(
        handle,
        pongoTransactionOptions(
          transactionOptions as
            PongoTransactionOptionsFor<DumboType> | undefined,
        ),
      ),

    schema: {
      get component() {
        return databaseComponent.component;
      },
      get migrations() {
        return databaseComponent.migrations;
      },
      sql: () => databaseComponent.migrator.sql(),
      print: () => databaseComponent.migrator.print(),
      ensureMigrated: () => databaseComponent.migrator.ensureMigrated(),
      migrate,
      renameCollection: databaseComponent.renameCollection,
    },
    sql: {
      async query<Result extends QueryResultRow = QueryResultRow>(
        sql: SQL,
        options?: CollectionOperationOptions & SQLQueryOptions,
      ): Promise<Result[]> {
        const result = await query<Result>(sql, options);
        return result.rows;
      },
      async command<Result extends QueryResultRow = QueryResultRow>(
        sql: SQL,
        options?: CollectionOperationOptions & SQLCommandOptions,
      ): Promise<QueryResult<Result>> {
        return command(sql, options);
      },
    },
  };

  const db = databaseComponent.expose(core) as Database;

  return db;
};
