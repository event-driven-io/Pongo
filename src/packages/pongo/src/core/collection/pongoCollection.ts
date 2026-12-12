import type { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import {
  isDefaultDatabaseSchema,
  getDatabaseMetadata,
  mapColumnToBigint,
  mapColumnToJSON,
  single,
  SQLTableReference,
  type AnyDumbo,
  type DatabaseDriverType,
  type DatabaseTransaction,
  type MigrationStyle,
  type QueryResult,
  type QueryResultRow,
  type SQLExecutor,
  type SQLExplain,
  type SQLQueryResultColumnMapping,
} from '@event-driven-io/dumbo';
import { v7 as uuid } from 'uuid';
import type {
  PongoCollectionComponent,
  PongoCollectionSQLBuilder,
  PongoDocumentCacheKey,
  WithId,
} from '..';
import {
  getIdsFromIdOnlyFilter,
  idFromFilter,
  NO_CONCURRENCY_CHECK,
  operationResult,
  PongoError,
  type AggregateOptions,
  type CollectionExplainOptions,
  type CollectionOperationOptions,
  type DeleteManyOptions,
  type DeleteOneOptions,
  type FindOptions,
  type InsertManyOptions,
  type InsertOneOptions,
  type OptionalUnlessRequiredIdAndVersion,
  type PongoAggregationStage,
  type PongoCollection,
  type PongoDb,
  type PongoDbCapabilities,
  type PongoDeleteManyResult,
  type PongoDeleteResult,
  type PongoDocument,
  type PongoFilter,
  type PongoInsertManyResult,
  type PongoInsertOneResult,
  type PongoLookupTarget,
  type PongoMigrationOptions,
  type PongoReplaceManyResult,
  type PongoSession,
  type PongoUpdate,
  type PongoUpdateManyResult,
  type PongoUpdateResult,
  type ReplaceManyOptions,
  type ReplaceOneOptions,
  type UpdateManyOptions,
  type UpdateOneOptions,
  type WithIdAndVersion,
  type WithoutId,
} from '..';
import { pongoCache, type CacheConfig, type PongoCache } from '../cache';
import { declaredPongoCollection } from '../schema/declaredPongoCollection';
import { aggregationStages, lookupsOf, withJoinedVersions } from './aggregate';
import { DocumentCommandHandler } from './handle';

export type PongoCollectionOptions<
  T extends PongoDocument = PongoDocument,
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Payload extends PongoDocument = T,
  Explain extends SQLExplain = SQLExplain,
> = {
  db: PongoDb<DriverType, PongoDbCapabilities<Explain>>;
  ensureSchema: (options?: CollectionOperationOptions) => Promise<void>;
  pool: AnyDumbo<DriverType>;
  component: PongoCollectionComponent;
  sqlBuilderFor: (
    collection: PongoCollectionComponent,
  ) => PongoCollectionSQLBuilder;
  schema?: {
    autoMigration?: MigrationStyle;
    versioning?: {
      upcast?: (doc: Payload) => T;
      downcast?: (doc: T) => Payload;
    };
  };
  errors?: { throwOnOperationFailures?: boolean };
  serializer: JSONSerializer;
  cache?: CacheConfig | 'disabled' | PongoCache | undefined;
};

type SessionOptions = { session?: PongoSession | undefined };

export const enlistIntoTransactionIfActive = async <
  DriverType extends DatabaseDriverType = DatabaseDriverType,
>(
  db: PongoDb<DriverType>,
  options: SessionOptions | undefined,
): Promise<DatabaseTransaction | null> => {
  const transaction = options?.session?.transaction;

  if (!transaction || !transaction.isActive) return null;

  return await transaction.enlistDatabase(db);
};

export const transactionExecutorOrDefault = async <
  DriverType extends DatabaseDriverType = DatabaseDriverType,
>(
  db: PongoDb<DriverType>,
  options: SessionOptions | undefined,
  defaultSqlExecutor: SQLExecutor,
): Promise<SQLExecutor> => {
  const existingTransaction = await enlistIntoTransactionIfActive(db, options);
  return existingTransaction?.execute ?? defaultSqlExecutor;
};

export const timeoutMSOf = (options: CollectionOperationOptions | undefined) =>
  options?.timeoutMS ??
  (options?.session?.inTransaction()
    ? undefined
    : options?.session?.defaultTimeoutMS);

export const pongoCollection = <
  T extends PongoDocument,
  DriverType extends DatabaseDriverType = DatabaseDriverType,
  Payload extends PongoDocument = T,
  Explain extends SQLExplain = SQLExplain,
>({
  db,
  ensureSchema: ensureMigrated,
  pool,
  component: initialComponent,
  sqlBuilderFor,
  schema,
  errors,
  serializer,
  cache: cacheOptions,
}: PongoCollectionOptions<T, DriverType, Payload, Explain>): PongoCollection<
  T,
  Explain
> => {
  let component = initialComponent;
  let SqlFor = sqlBuilderFor(component);
  const sqlExecutor = pool.execute;

  const cache = pongoCache(cacheOptions);

  const columnMapping = {
    mapping: {
      ...mapColumnToJSON('data', serializer),
      ...mapColumnToBigint('_version'),
    } satisfies SQLQueryResultColumnMapping,
  };

  const command = async <Result extends QueryResultRow = QueryResultRow>(
    sql: SQL,
    options?: CollectionOperationOptions,
  ) =>
    (
      await transactionExecutorOrDefault(db, options, sqlExecutor)
    ).command<Result>(sql, {
      timeoutMS: timeoutMSOf(options),
      abort: options?.abort,
      ...columnMapping,
    });

  const query = async <T extends QueryResultRow>(
    sql: SQL,
    options?: CollectionOperationOptions,
  ) =>
    (await transactionExecutorOrDefault(db, options, sqlExecutor)).query<T>(
      sql,
      {
        timeoutMS: timeoutMSOf(options),
        abort: options?.abort,
        ...columnMapping,
      },
    );

  const upcast =
    schema?.versioning?.upcast ?? ((doc: Payload) => doc as unknown as T);

  const downcast =
    schema?.versioning?.downcast ?? ((doc: T) => doc as unknown as Payload);

  const toStored = (
    document: WithIdAndVersion<T>,
  ): WithIdAndVersion<Payload> => ({
    ...downcast(document),
    _id: document._id,
    _version: document._version,
  });

  const fromStored = (
    stored: WithIdAndVersion<Payload>,
  ): WithIdAndVersion<T> => ({
    ...upcast(stored),
    _id: stored._id,
    _version: stored._version,
  });

  const findOneStoredFromDb = async (
    filter: PongoFilter<T>,
    options?: CollectionOperationOptions,
  ): Promise<WithIdAndVersion<Payload> | null> => {
    const result = await query<{
      data: Payload;
      _id: string;
      _version: bigint;
    }>(SqlFor.findOne(filter), options);
    const row = result.rows[0];
    return row ? { ...row.data, _id: row._id, _version: row._version } : null;
  };

  const cacheKey = (id: string): PongoDocumentCacheKey =>
    `${db.databaseName}:${component.fullName.databaseSchemaName}.${component.tableName}:${id}`;

  const txCacheFor = (options: CollectionOperationOptions | undefined) =>
    options?.session?.transaction?.cache ?? null;

  const resolveFromCache = async (
    key: PongoDocumentCacheKey,
    options: CollectionOperationOptions | undefined,
  ): Promise<WithIdAndVersion<Payload> | null | undefined> => {
    const txCache = txCacheFor(options);
    if (txCache) {
      const cached = await txCache.get<WithIdAndVersion<Payload>>(key);
      if (cached !== undefined) return cached;
    }
    return cache.get<WithIdAndVersion<Payload>>(key);
  };

  const findManyFromCache = async (
    keys: PongoDocumentCacheKey[],
    options: CollectionOperationOptions | undefined,
  ): Promise<(WithIdAndVersion<Payload> | null | undefined)[]> => {
    const txCache = txCacheFor(options);

    if (!txCache) {
      return cache.getMany<WithIdAndVersion<Payload>>(keys);
    }

    const txResults = await txCache.getMany<WithIdAndVersion<Payload>>(keys);
    const mainResults = await cache.getMany<WithIdAndVersion<Payload>>(keys);
    return keys.map((_, i) =>
      txResults[i] !== undefined ? txResults[i] : mainResults[i],
    );
  };

  const fetchByIds = async (
    ids: string[],
    options: CollectionOperationOptions | undefined,
  ): Promise<(WithIdAndVersion<Payload> | null)[]> => {
    const cachedResults = await findManyFromCache(ids.map(cacheKey), options);

    const missIds = ids.filter((_, i) => cachedResults[i] === undefined);

    let dbDocsById = new Map<string, WithIdAndVersion<Payload>>();
    if (missIds.length > 0) {
      const dbResult = await query<{
        data: Payload;
        _id: string;
        _version: bigint;
      }>(SqlFor.find({ _id: { $in: missIds } }, options), options);
      const dbDocs = dbResult.rows.map((row) => ({
        ...row.data,
        _id: row._id,
        _version: row._version,
      }));
      dbDocsById = new Map(dbDocs.map((d) => [d._id, d]));
      const leftovers = missIds.map(
        (id) => [id, dbDocsById.get(id) ?? null] as const,
      );
      await cacheSetMany(
        leftovers.map((d) => d[1]).filter((d) => d !== null),
        options,
      );
      await cacheDeleteMany(
        leftovers.filter(([, doc]) => doc === null).map(([id]) => id),
        options,
      );
    }

    return ids.map((id, i) => {
      const cached = cachedResults[i];
      if (cached !== undefined) return cached;
      return dbDocsById.get(id) ?? null;
    });
  };

  const findManyByIds = async (
    ids: string[],
    options: FindOptions | undefined,
  ): Promise<WithIdAndVersion<T>[]> => {
    const results = await fetchByIds(ids, options);
    return results.filter((doc) => doc !== null).map(fromStored);
  };

  const cacheSet = (
    value: WithIdAndVersion<Payload>,
    options: CollectionOperationOptions | undefined,
  ) => {
    const key = cacheKey(value._id);
    const txCache = txCacheFor(options);

    if (txCache) return txCache.set(key, value, { mainCache: cache });

    return cache.set(key, value);
  };

  const cacheSetMany = (
    documents: WithIdAndVersion<Payload>[],
    options: CollectionOperationOptions | undefined,
  ) => {
    const txCache = txCacheFor(options);
    const entries = documents.map((d) => ({ key: cacheKey(d._id), value: d }));

    if (txCache) return txCache.setMany(entries, { mainCache: cache });
    return cache.setMany(entries);
  };

  const cacheDelete = (
    id: string,
    options: CollectionOperationOptions | undefined,
  ) => {
    const txCache = txCacheFor(options);
    const key = cacheKey(id);

    if (txCache) return txCache.delete(key, { mainCache: cache });
    return cache.delete(key);
  };

  const cacheDeleteMany = (
    ids: string[],
    options: CollectionOperationOptions | undefined,
  ) => {
    const txCache = txCacheFor(options);
    const keys = ids.map(cacheKey);

    if (txCache) return txCache.deleteMany(keys, { mainCache: cache });
    return cache.deleteMany(keys);
  };

  const foundLookupTables = new Map<string, PongoLookupTarget>();

  const lookupTargets = async (
    stages: PongoAggregationStage[],
    options: CollectionOperationOptions | undefined,
  ): Promise<Map<string, PongoLookupTarget>> => {
    const { databaseSchemaName } = component.fullName;
    const targets = new Map<string, PongoLookupTarget>();

    for (const { from } of lookupsOf(stages)) {
      if (targets.has(from)) continue;

      const declared = declaredPongoCollection(
        db.schema.component,
        from,
        databaseSchemaName,
      );
      const known: PongoLookupTarget | undefined = declared
        ? { tableReference: declared.fullName, collection: declared }
        : foundLookupTables.get(from);
      if (known !== undefined) {
        targets.set(from, known);
        continue;
      }

      const exists = await getDatabaseMetadata(db.driverType)?.tableExists(
        await transactionExecutorOrDefault(db, options, sqlExecutor),
        from,
        {
          databaseSchemaName: isDefaultDatabaseSchema(databaseSchemaName)
            ? undefined
            : databaseSchemaName,
          timeoutMS: timeoutMSOf(options),
          abort: options?.abort,
        },
      );
      if (!exists) continue;

      const found: PongoLookupTarget = {
        tableReference: SQLTableReference.from({
          databaseSchemaName,
          tableName: from,
        }),
        collection: undefined,
      };
      foundLookupTables.set(from, found);
      targets.set(from, found);
    }

    return targets;
  };

  const deleteManyByIds = async (
    ids: Array<{ _id: string; _version?: bigint }>,
    options?: CollectionOperationOptions,
  ): Promise<PongoDeleteManyResult & { deletedIds: Set<string> }> => {
    await ensureMigrated(options);

    const result = await command<{ _id: string; deleted?: number }>(
      SqlFor.deleteManyByIds(ids),
      options,
    );

    const deletedIds = new Set(
      result.rows.filter((row) => (row.deleted ?? 1) > 0).map((row) => row._id),
    );

    if (!options?.skipCache) {
      await cacheDeleteMany([...deletedIds], options);
    }

    return operationResult<PongoDeleteManyResult & { deletedIds: Set<string> }>(
      {
        successful: deletedIds.size > 0,
        deletedCount: deletedIds.size,
        matchedCount: ids.length,
        deletedIds,
      },
      {
        operationName: 'deleteManyByIds',
        collectionName: component.tableName,
        serializer,
        errors,
      },
    );
  };

  const isInsertedRow = (inserted: boolean | number | bigint | undefined) =>
    inserted === true || inserted === 1 || inserted === 1n;

  const executeUpsert = async (
    storedRows: WithId<Payload>[],
    options?: CollectionOperationOptions,
  ): Promise<{
    writtenIds: string[];
    upsertedIds: string[];
    versions: Map<string, bigint>;
  }> => {
    const result = await command<UpsertSqlResult>(
      SqlFor.insertOrReplace(storedRows),
      options,
    );

    const writtenIds = result.rows.map((r) => r._id);
    const upsertedIds = result.rows
      .filter((r) => isInsertedRow(r.inserted))
      .map((r) => r._id);
    const versions = new Map<string, bigint>(
      result.rows.map((r) => [r._id, BigInt(r.version ?? 1n)]),
    );

    if (!options?.skipCache) {
      const writtenSet = new Set(writtenIds);
      const cacheEntries = storedRows
        .filter((r) => writtenSet.has(r._id))
        .map((r) => ({ ...r, _version: versions.get(r._id) ?? 1n }));
      if (cacheEntries.length > 0) await cacheSetMany(cacheEntries, options);
    }

    return { writtenIds, upsertedIds, versions };
  };

  const collection: PongoCollection<T, Explain> = {
    dbName: db.databaseName,
    get collectionName() {
      return component.tableName;
    },
    createCollection: async (options?: CollectionOperationOptions) => {
      await db.schema.migrate({ session: options?.session });
    },
    insertOne: async (
      document: OptionalUnlessRequiredIdAndVersion<T>,
      options?: InsertOneOptions,
    ): Promise<PongoInsertOneResult> => {
      await ensureMigrated(options);

      const _id = (document._id as string | undefined | null) ?? uuid();
      const _version = document._version ?? 1n;
      const stored = toStored({
        ...(document as T),
        _id,
        _version: _version,
      });

      if (options?.upsert) {
        const { writtenIds, versions } = await executeUpsert([stored], options);

        const successful = writtenIds.length > 0;
        const nextExpectedVersion = versions.get(_id) ?? _version;

        return operationResult<PongoInsertOneResult>(
          {
            successful,
            insertedId: successful ? _id : null,
            nextExpectedVersion,
          },
          {
            operationName: 'insertOne',
            collectionName: component.tableName,
            serializer,
            errors,
          },
        );
      }

      const result = await command(
        SqlFor.insertOne(
          stored as unknown as OptionalUnlessRequiredIdAndVersion<Payload>,
        ),
        options,
      );

      const successful = (result.rowCount ?? 0) > 0;

      if (successful && !options?.skipCache) {
        await cacheSet(stored, options);
      }

      return operationResult<PongoInsertOneResult>(
        {
          successful,
          insertedId: successful ? _id : null,
          nextExpectedVersion: _version,
        },
        {
          operationName: 'insertOne',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );
    },
    insertMany: async (
      documents: OptionalUnlessRequiredIdAndVersion<T>[],
      options?: InsertManyOptions,
    ): Promise<PongoInsertManyResult> => {
      await ensureMigrated(options);

      const documentsWithMetadata = documents.map((doc) =>
        doc._id && doc._version
          ? (doc as WithIdAndVersion<T>)
          : ({
              ...doc,
              _id: doc._id ?? uuid(),
              _version: doc._version ?? 1n,
            } as WithIdAndVersion<T>),
      );

      const rows: WithIdAndVersion<Payload>[] = documentsWithMetadata.map((d) =>
        toStored(d),
      );

      if (options?.upsert) {
        const { writtenIds } = await executeUpsert(rows, options);

        return operationResult<PongoInsertManyResult>(
          {
            successful: writtenIds.length === rows.length,
            insertedCount: writtenIds.length,
            insertedIds: writtenIds,
          },
          {
            operationName: 'insertMany',
            collectionName: component.tableName,
            serializer,
            errors,
          },
        );
      }

      const result = await command(
        SqlFor.insertMany(
          rows as unknown as OptionalUnlessRequiredIdAndVersion<Payload>[],
        ),
        options,
      );

      if (!options?.skipCache) {
        const insertedIdSet = new Set(result.rows.map((d) => d._id as string));
        await cacheSetMany(
          rows.filter((r) => insertedIdSet.has(r._id)),
          options,
        );
      }

      return operationResult<PongoInsertManyResult>(
        {
          successful: result.rowCount === rows.length,
          insertedCount: result.rowCount ?? 0,
          insertedIds: result.rows.map((d) => d._id as string),
        },
        {
          operationName: 'insertMany',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );
    },
    updateOne: async (
      filter: PongoFilter<T>,
      update: PongoUpdate<T>,
      options?: UpdateOneOptions,
    ): Promise<PongoUpdateResult> => {
      await ensureMigrated(options);

      const result = await command<UpdateSqlResult>(
        SqlFor.updateOne(filter, update, options),
        options,
      );

      const opResult = operationResult<PongoUpdateResult>(
        {
          successful:
            result.rows.length > 0 &&
            result.rows[0]!.modified === result.rows[0]!.matched,
          modifiedCount: result.rows[0]?.modified ?? 0,
          matchedCount: result.rows[0]?.matched ?? 0,
          upsertedId: null,
          upsertedCount: 0,
          nextExpectedVersion: BigInt(result.rows[0]?.version ?? 0n),
        },
        {
          operationName: 'updateOne',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );

      if (opResult.successful && !options?.skipCache) {
        const id = idFromFilter(filter);
        if (id) await cacheDelete(id, options);
      }

      return opResult;
    },
    replaceOne: async (
      filter: PongoFilter<T>,
      document: WithoutId<T>,
      options?: ReplaceOneOptions,
    ): Promise<PongoUpdateResult> => {
      await ensureMigrated(options);

      const noConcurrencyCheck =
        options?.expectedVersion === undefined ||
        options.expectedVersion === NO_CONCURRENCY_CHECK;

      if (options?.upsert && noConcurrencyCheck) {
        const filterId = idFromFilter(filter);

        if (filterId !== undefined) {
          const stored = toStored({
            ...(document as T),
            _id: filterId,
            _version: 1n,
          });

          const { writtenIds, upsertedIds, versions } = await executeUpsert(
            [stored],
            options,
          );

          const written = writtenIds.length > 0;
          const nextExpectedVersion = versions.get(filterId) ?? 1n;
          const inserted = upsertedIds.length > 0;

          return operationResult<PongoUpdateResult>(
            {
              successful: written,
              modifiedCount: written && !inserted ? 1 : 0,
              matchedCount: written && !inserted ? 1 : 0,
              upsertedId: inserted ? filterId : null,
              upsertedCount: inserted ? 1 : 0,
              nextExpectedVersion,
            },
            {
              operationName: 'replaceOne',
              collectionName: component.tableName,
              serializer,
              errors,
            },
          );
        }

        const newId = uuid();
        const downcasted = downcast(document as T);
        const result = await command<UpsertSqlResult>(
          SqlFor.replaceOrInsertOne(
            filter,
            downcasted as unknown as WithoutId<T>,
            newId,
          ),
          options,
        );

        const row = result.rows[0];
        const written = row !== undefined;
        const returnedId = row?._id ?? newId;
        const nextExpectedVersion = BigInt(row?.version ?? 1n);
        const inserted = written && isInsertedRow(row.inserted);

        if (written && !options?.skipCache) {
          await cacheSet(
            toStored({
              ...document,
              _id: returnedId,
              _version: nextExpectedVersion,
            } as WithIdAndVersion<T>),
            options,
          );
        }

        return operationResult<PongoUpdateResult>(
          {
            successful: written,
            modifiedCount: written && !inserted ? 1 : 0,
            matchedCount: written && !inserted ? 1 : 0,
            upsertedId: inserted ? returnedId : null,
            upsertedCount: inserted ? 1 : 0,
            nextExpectedVersion,
          },
          {
            operationName: 'replaceOne',
            collectionName: component.tableName,
            serializer,
            errors,
          },
        );
      }

      const downcasted = downcast(document as T);

      const result = await command<UpdateSqlResult>(
        SqlFor.replaceOne(
          filter,
          downcasted as unknown as WithoutId<T>,
          options,
        ),
        options,
      );

      const opResult = operationResult<PongoUpdateResult>(
        {
          successful: result.rows.length > 0 && result.rows[0]!.modified > 0,
          modifiedCount: result.rows[0]?.modified ?? 0,
          matchedCount: result.rows[0]?.matched ?? 0,
          upsertedId: null,
          upsertedCount: 0,
          nextExpectedVersion: BigInt(result.rows[0]?.version ?? 0n),
        },
        {
          operationName: 'replaceOne',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );

      if (opResult.successful && !options?.skipCache) {
        const _id = idFromFilter(filter);
        if (_id) {
          await cacheSet(
            toStored({
              ...document,
              _id,
              _version: opResult.nextExpectedVersion,
            } as WithIdAndVersion<T>),
            options,
          );
        }
      }

      return opResult;
    },
    updateMany: async (
      filter: PongoFilter<T>,
      update: PongoUpdate<T>,
      options?: UpdateManyOptions,
    ): Promise<PongoUpdateManyResult> => {
      await ensureMigrated(options);

      // TODO: add a similar filter checking if filter is not ids only
      const result = await command(SqlFor.updateMany(filter, update), options);

      return operationResult<PongoUpdateManyResult>(
        {
          successful: true,
          modifiedCount: result.rowCount ?? 0,
          matchedCount: result.rowCount ?? 0,
        },
        {
          operationName: 'updateMany',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );
    },
    deleteOne: async (
      filter?: PongoFilter<T>,
      options?: DeleteOneOptions,
    ): Promise<PongoDeleteResult> => {
      await ensureMigrated(options);

      const result = await command<DeleteSqlResult>(
        SqlFor.deleteOne(filter ?? {}, options),
        options,
      );

      const opResult = operationResult<PongoDeleteResult>(
        {
          successful: result.rows.length > 0 && result.rows[0]!.deleted! > 0,
          deletedCount: result.rows[0]?.deleted ?? 0,
          matchedCount: result.rows[0]?.matched ?? 0,
        },
        {
          operationName: 'deleteOne',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );

      if (opResult.successful && !options?.skipCache && filter) {
        const id = idFromFilter(filter);
        if (id) await cacheDelete(id, options);
      }

      return opResult;
    },
    deleteMany: async (
      filter?: PongoFilter<T>,
      options?: DeleteManyOptions,
    ): Promise<PongoDeleteManyResult> => {
      const ids = filter ? getIdsFromIdOnlyFilter(filter) : null;
      if (ids)
        return deleteManyByIds(
          ids.map((id) => ({ _id: id })),
          options,
        );

      await ensureMigrated(options);

      const result = await command(SqlFor.deleteMany(filter ?? {}), options);

      return operationResult<PongoDeleteManyResult>(
        {
          successful: (result.rowCount ?? 0) > 0,
          deletedCount: result.rowCount ?? 0,
          matchedCount: result.rowCount ?? 0,
        },
        {
          operationName: 'deleteMany',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );
    },
    findOne: async (
      filter?: PongoFilter<T>,
      options?: CollectionOperationOptions,
    ): Promise<WithIdAndVersion<T> | null> => {
      await ensureMigrated(options);

      const id = filter && !options?.skipCache ? idFromFilter(filter) : null;

      if (id) {
        const cached = await resolveFromCache(cacheKey(id), options);
        if (cached !== undefined)
          return cached !== null ? fromStored(cached) : null;

        const stored = await findOneStoredFromDb(filter!, options);
        if (stored) await cacheSet(stored, options);
        else await cacheDelete(id, options);
        return stored ? fromStored(stored) : null;
      }

      const stored = await findOneStoredFromDb(filter ?? {}, options);
      return stored ? fromStored(stored) : null;
    },
    findOneAndDelete: async (
      filter: PongoFilter<T>,
      options?: DeleteOneOptions,
    ): Promise<WithIdAndVersion<T> | null> => {
      await ensureMigrated(options);

      const existingDoc = await collection.findOne(filter, options);

      if (existingDoc === null) return null;

      await collection.deleteOne(filter, options);
      return existingDoc;
    },
    findOneAndReplace: async (
      filter: PongoFilter<T>,
      replacement: WithoutId<T>,
      options?: ReplaceOneOptions,
    ): Promise<WithIdAndVersion<T> | null> => {
      await ensureMigrated(options);

      const existingDoc = await collection.findOne(filter, options);

      if (existingDoc === null) return null;

      await collection.replaceOne(filter, replacement, options);
      return existingDoc;
    },
    findOneAndUpdate: async (
      filter: PongoFilter<T>,
      update: PongoUpdate<T>,
      options?: UpdateOneOptions,
    ): Promise<WithIdAndVersion<T> | null> => {
      await ensureMigrated(options);

      const existingDoc = await collection.findOne(filter, options);

      if (existingDoc === null) return null;

      await collection.updateOne(filter, update, options);
      return existingDoc;
    },
    replaceMany: async (
      documents: Array<WithIdAndVersion<T>> | Array<WithId<T>>,
      options?: ReplaceManyOptions,
    ): Promise<PongoReplaceManyResult> => {
      await ensureMigrated(options);

      const rows: (WithIdAndVersion<Payload> | WithId<Payload>)[] =
        documents.map((d) => toStored(d as WithIdAndVersion<T>));

      if (options?.upsert) {
        const versioned = documents.map(
          (d) => '_version' in d && d._version !== undefined,
        );
        const hasVersions = versioned.some((v) => v);
        const allVersioned = versioned.every((v) => v);

        if (hasVersions && !allVersioned)
          throw new PongoError(
            'replaceMany with upsert cannot mix documents with and without _version in a single batch',
          );

        if (!hasVersions) {
          const { writtenIds, upsertedIds, versions } = await executeUpsert(
            rows,
            options,
          );
          const conflictIds = documents
            .map((d) => d._id)
            .filter((id) => !writtenIds.includes(id));

          return operationResult<PongoReplaceManyResult>(
            {
              successful: conflictIds.length === 0,
              modifiedCount: writtenIds.length,
              matchedCount: documents.length,
              modifiedIds: [...writtenIds],
              upsertedCount: upsertedIds.length,
              upsertedIds: [...upsertedIds],
              conflictIds: [...conflictIds],
              nextExpectedVersions: versions,
            },
            {
              operationName: 'replaceMany',
              collectionName: component.tableName,
              serializer,
              errors,
            },
          );
        }
      }

      const result = await command<{
        _id: string;
        version?: bigint | string | number;
      }>(SqlFor.replaceMany(rows), options);

      const modifiedIds = result.rows.map((row) => row._id);
      const conflictIds = documents
        .map((d) => d._id)
        .filter((id) => !modifiedIds.includes(id));
      const versions = new Map<string, bigint>(
        result.rows.map((row) => [row._id, BigInt(row.version ?? 1n)]),
      );

      if (!options?.skipCache) {
        const cacheEntries = rows
          .filter((r) => modifiedIds.includes(r._id))
          .map((r) => ({
            ...r,
            _version:
              versions.get(r._id) ?? (r._version as bigint | undefined) ?? 1n,
          }));
        if (cacheEntries.length > 0) await cacheSetMany(cacheEntries, options);

        if (conflictIds.length > 0)
          await cacheDeleteMany([...conflictIds], options);
      }

      return operationResult<PongoReplaceManyResult>(
        {
          successful: modifiedIds.length > 0 && conflictIds.length === 0,
          modifiedCount: modifiedIds.length,
          matchedCount: documents.length,
          modifiedIds: [...modifiedIds],
          upsertedCount: 0,
          upsertedIds: [],
          conflictIds: [...conflictIds],
          nextExpectedVersions: versions,
        },
        {
          operationName: 'replaceMany',
          collectionName: component.tableName,
          serializer,
          errors,
        },
      );
    },
    handle: DocumentCommandHandler<T>({
      collectionName: component.tableName,
      serializer,
      errors,
      storage: {
        ensureCollectionCreated: ensureMigrated,
        fetchByIds: (ids, options) =>
          fetchByIds(ids, options).then((rows) =>
            rows.map((stored) => (stored ? fromStored(stored) : null)),
          ),
        insertMany: (docs, options) => collection.insertMany(docs, options),
        replaceMany: (docs, options) => collection.replaceMany(docs, options),
        deleteManyByIds,
      },
    }),
    find: async (
      filter?: PongoFilter<T>,
      options?: FindOptions,
    ): Promise<WithIdAndVersion<T>[]> => {
      await ensureMigrated(options);

      if (!options?.skipCache && filter) {
        const ids = getIdsFromIdOnlyFilter(filter);
        if (ids && ids.length > 0) return findManyByIds(ids, options);
      }

      const result = await query<{
        data: Payload;
        _id: string;
        _version: bigint;
      }>(SqlFor.find(filter ?? {}, options), options);
      return result.rows.map((row) =>
        fromStored({ ...row.data, _id: row._id, _version: row._version }),
      );
    },
    countDocuments: async (
      filter?: PongoFilter<T>,
      options?: CollectionOperationOptions,
    ): Promise<number | bigint> => {
      await ensureMigrated(options);

      const { count } = await single(
        query<{ count: number | bigint }>(
          SqlFor.countDocuments(filter ?? {}),
          options,
        ),
      );
      return count;
    },
    aggregate: async <Result extends PongoDocument = PongoDocument>(
      pipeline: PongoAggregationStage[],
      options?: AggregateOptions,
    ): Promise<WithIdAndVersion<Result>[]> => {
      const stages = aggregationStages(pipeline);
      await ensureMigrated(options);

      const result = await query<{
        data: Result;
        _id: string;
        _version: bigint;
      }>(
        SqlFor.aggregate(stages, await lookupTargets(stages, options)),
        options,
      );
      return result.rows.map((row) =>
        withJoinedVersions(
          { ...row.data, _id: row._id, _version: row._version },
          stages,
        ),
      );
    },
    drop: async (options?: CollectionOperationOptions): Promise<boolean> => {
      await ensureMigrated(options);
      const result = await command(SqlFor.drop(), options);
      return (result?.rowCount ?? 0) > 0;
    },
    rename: async (
      newName: string,
      options?: CollectionOperationOptions,
    ): Promise<PongoCollection<T, Explain>> => {
      component = db.schema.renameCollection(component, newName);
      SqlFor = sqlBuilderFor(component);

      if ((schema?.autoMigration ?? 'CreateOrUpdate') === 'CreateOrUpdate')
        await db.schema.migrate({
          session: options?.session,
          migrationTimeoutMS: timeoutMSOf(options),
        });

      return collection;
    },
    close: () => cache.close(),

    sql: {
      async explain<ExplainOverride extends SQLExplain = Explain>(
        sql: SQL,
        options?: CollectionExplainOptions<ExplainOverride['options']>,
      ): Promise<ExplainOverride['plan']> {
        await ensureMigrated(options);
        const {
          session: _session,
          skipCache: _skipCache,
          timeoutMS: _timeoutMS,
          abort,
          ...explainOptions
        } = options ?? {};
        return (
          await transactionExecutorOrDefault(db, options, sqlExecutor)
        ).explain(sql, {
          ...explainOptions,
          timeoutMS: timeoutMSOf(options),
          abort,
        });
      },
      async query<Result extends QueryResultRow = QueryResultRow>(
        sql: SQL,
        options?: CollectionOperationOptions,
      ): Promise<Result[]> {
        await ensureMigrated(options);

        const result = await query<Result>(sql, options);
        return result.rows;
      },
      async command<Result extends QueryResultRow = QueryResultRow>(
        sql: SQL,
        options?: CollectionOperationOptions,
      ): Promise<QueryResult<Result>> {
        await ensureMigrated(options);

        return command(sql, options);
      },
    },
    schema: {
      get component() {
        return component;
      },
      migrate: (options?: PongoMigrationOptions) => db.schema.migrate(options),
    },
  };

  return collection;
};

type UpdateSqlResult = {
  matched: number | bigint;
  modified: number | bigint;
  version: bigint;
};

type UpsertSqlResult = {
  _id: string;
  version: bigint | string | number;
  inserted?: boolean | number | bigint;
};

type DeleteSqlResult = {
  matched: number | bigint | null;
  deleted: number | bigint | null;
};
