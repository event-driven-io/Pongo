import type { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import {
  getDatabaseMetadata,
  DefaultDatabaseSchemaName,
  schemaComponentMigrator,
  type AnyDumbo,
  type Dumbo,
  type MigrationStyle,
  type MigratorOptions,
  type MigrationTableOptions,
  type QueryResult,
  type QueryResultRow,
  type SQLCommandOptions,
  type SQLExplain,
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
  CollectionExplainOptions,
  CollectionOperationOptions,
  PongoDb,
  PongoMigrationOptions,
} from '../typing';
import { PongoDatabaseComponent } from './pongoDatabaseComponent';

type PongoTransactionOptionsFor<DumboType extends Dumbo> =
  NonNullable<
    Parameters<DumboType['transaction']>[0]
  > extends PongoNestedTransactionOptions
    ? NonNullable<Parameters<DumboType['transaction']>[0]>
    : PongoNestedTransactionOptions;

export type PongoDatabaseOptions<
  DumboType extends Dumbo = Dumbo,
  Definition extends PongoDbSchema = PongoDbSchema,
> = {
  databaseName: string;
  pool: DumboType;
  serializer: JSONSerializer;
  defaultSchemaName?: string | undefined;
  sqlBuilderFor: (
    collection: PongoCollectionComponent,
  ) => PongoCollectionSQLBuilder;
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
  DumboType extends AnyDumbo<Database['driverType']> = AnyDumbo<
    Database['driverType']
  >,
>(
  options: PongoDatabaseOptions<DumboType>,
): Database => {
  const { databaseName, pool, cache: cacheOptions, serializer } = options;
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

  const driverType = pool.driverType;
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
        component,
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
      : migrator.migrate({
          ...migrationOptions,
          execute: await openTransactionExecutor(operationOptions),
        }));
  };

  const openTransactionExecutor = async (
    operationOptions?: CollectionOperationOptions,
  ) => {
    const isOpen =
      operationOptions?.session?.transaction?.databaseName === databaseName;
    const supportsMultipleWriters =
      getDatabaseMetadata(driverType)?.capabilities.supportsMultipleWriters ??
      true;
    if (!isOpen || supportsMultipleWriters) return undefined;

    return (await enlistIntoTransactionIfActive(db, operationOptions))?.execute;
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
      async explain<Explain extends SQLExplain = SQLExplain>(
        sql: SQL,
        options?: CollectionExplainOptions<Explain['options']>,
      ): Promise<Explain['plan']> {
        const {
          session: _session,
          skipCache: _skipCache,
          timeoutMS: _timeoutMS,
          abort,
          ...explainOptions
        } = options ?? {};
        return (
          await transactionExecutorOrDefault(db, options, pool.execute)
        ).explain(sql, {
          ...explainOptions,
          timeoutMS: timeoutMSOf(options),
          abort,
        });
      },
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
