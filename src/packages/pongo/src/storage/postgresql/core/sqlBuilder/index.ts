import {
  createTableSQL,
  isSQL,
  jsonDocumentIndexOf,
  jsonPathIndexOf,
  JSONParam,
  SQL,
  type JSONSerializer,
  type SQLTableReference,
} from '@event-driven-io/dumbo';
import {
  expectedVersionPredicate,
  type DeleteOneOptions,
  type ExpectedDocumentVersion,
  type FindOptions,
  type OptionalUnlessRequiredIdAndVersion,
  type PongoCollectionComponent,
  type PongoCollectionSQLBuilder,
  type PongoFilter,
  type PongoUpdate,
  type ReplaceOneOptions,
  type UpdateOneOptions,
  type WithId,
  type WithIdAndVersion,
  type WithoutId,
  type PongoAggregationStage,
  type PongoLookupTargets,
  type PongoSort,
} from '../../../../core';
import { aggregateSQL } from '../../../../core/collection/aggregate';
import { filterQueryBuilder, lookupDocuments } from './filter';
import { buildUpdateQuery } from './update';

const versionCheckClause = (
  collection: SQLTableReference,
  expectedVersion: ExpectedDocumentVersion | undefined,
): SQL => {
  const predicate = expectedVersionPredicate(expectedVersion);
  return predicate.operator === 'none'
    ? SQL.EMPTY
    : SQL`AND ${collection}._version = ${predicate.value}`;
};

export const postgresSQLBuilder = (
  collection: PongoCollectionComponent,
  serializer: JSONSerializer,
): PongoCollectionSQLBuilder => {
  const tableReference = collection.fullName;
  const hasCustomIndex = Object.values(collection.indexes).some(
    (index) => index.sql !== undefined,
  );
  const constructFilterQuery = filterQueryBuilder({
    wholeDocument: jsonDocumentIndexOf(collection, 'data') !== undefined,
    indexedPath: (path) =>
      hasCustomIndex || jsonPathIndexOf(collection, 'data', path) !== undefined,
  });

  return {
    createCollection: (): SQL[] => [createTableSQL(collection)],
    insertOne: <T>(document: OptionalUnlessRequiredIdAndVersion<T>): SQL => {
      const serialized = JSONParam.document(document, serializer);
      const id = document._id;
      const version = document._version ?? 1n;

      return SQL`
      INSERT INTO ${tableReference} (_id, data, _version)
      VALUES (${id}, ${serialized}, ${version}) ON CONFLICT(_id) DO NOTHING;`;
    },
    insertMany: <T>(
      documents: OptionalUnlessRequiredIdAndVersion<T>[],
    ): SQL => {
      const values = SQL.merge(
        documents.map(
          (doc) =>
            SQL`(${doc._id}, ${JSONParam.document(doc, serializer)}, ${doc._version ?? 1n})`,
        ),
        ',',
      );

      return SQL`
      INSERT INTO ${tableReference} (_id, data, _version) VALUES ${values}
      ON CONFLICT(_id) DO NOTHING
      RETURNING _id;`;
    },
    insertOrReplace: <T>(documents: Array<WithId<T>>): SQL => {
      const col = tableReference;
      const values = SQL.merge(
        documents.map(
          (d) =>
            SQL`(${d._id}::text, ${JSONParam.document(d, serializer)}::jsonb || jsonb_build_object('_id', ${d._id}::text) || jsonb_build_object('_version', '1'::text), 1::bigint)`,
        ),
        ',',
      );

      return SQL`
      INSERT INTO ${col} (_id, data, _version)
      VALUES ${values}
      ON CONFLICT(_id) DO UPDATE SET
        data = EXCLUDED.data
          || jsonb_build_object('_id', ${col}._id)
          || jsonb_build_object('_version', (${col}._version + 1)::text),
        _version = ${col}._version + 1
      RETURNING _id, _version AS version, (xmax = 0) AS inserted;`;
    },
    replaceOrInsertOne: <T>(
      filter: PongoFilter<T> | SQL,
      document: WithoutId<T>,
      newId: string,
    ): SQL => {
      const col = tableReference;
      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`
      WITH target AS MATERIALIZED (
        SELECT COALESCE(
          (SELECT _id FROM ${col} ${where(filterQuery)} LIMIT 1),
          ${newId}::text
        ) AS _id
      )
      INSERT INTO ${col} (_id, data, _version)
      SELECT
        target._id,
        ${JSONParam.document(document, serializer)}::jsonb
          || jsonb_build_object('_id', target._id)
          || jsonb_build_object('_version', '1'::text),
        1::bigint
      FROM target
      ON CONFLICT(_id) DO UPDATE SET
        data = EXCLUDED.data
          || jsonb_build_object('_id', ${col}._id)
          || jsonb_build_object('_version', (${col}._version + 1)::text),
        _version = ${col}._version + 1
      RETURNING _id, _version AS version, (xmax = 0) AS inserted;`;
    },
    updateOne: <T>(
      filter: PongoFilter<T> | SQL,
      update: PongoUpdate<T> | SQL,
      options?: UpdateOneOptions,
    ): SQL => {
      const expectedVersionUpdate = versionCheckClause(
        tableReference,
        options?.expectedVersion,
      );

      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);
      const updateQuery = isSQL(update) ? update : buildUpdateQuery(update);

      return SQL`
      WITH existing AS (
        SELECT _id, _version as current_version
        FROM ${tableReference} ${where(filterQuery)}
        LIMIT 1
      ),
      updated AS (
        UPDATE ${tableReference}
        SET
          data = ${updateQuery} || jsonb_build_object('_id', ${tableReference}._id) || jsonb_build_object('_version', (_version + 1)::text),
          _version = _version + 1
        FROM existing
        WHERE ${tableReference}._id = existing._id ${expectedVersionUpdate}
        RETURNING ${tableReference}._id, ${tableReference}._version
      )
      SELECT
        existing._id,
        COALESCE(updated._version, existing.current_version) AS version,
        COUNT(existing._id) over() AS matched,
        COUNT(updated._id) over() AS modified
      FROM existing
      LEFT JOIN updated
      ON existing._id = updated._id;`;
    },
    replaceOne: <T>(
      filter: PongoFilter<T> | SQL,
      document: WithoutId<T>,
      options?: ReplaceOneOptions,
    ): SQL => {
      const expectedVersionUpdate = versionCheckClause(
        tableReference,
        options?.expectedVersion,
      );

      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`
      WITH existing AS (
        SELECT _id, _version as current_version
        FROM ${tableReference} ${where(filterQuery)}
        LIMIT 1
      ),
      updated AS (
        UPDATE ${tableReference}
        SET
          data = ${JSONParam.document(document, serializer)} || jsonb_build_object('_id', ${tableReference}._id) || jsonb_build_object('_version', (_version + 1)::text),
          _version = _version + 1
        FROM existing
        WHERE ${tableReference}._id = existing._id ${expectedVersionUpdate}
        RETURNING ${tableReference}._id, ${tableReference}._version
      )
      SELECT
        existing._id,
        COALESCE(updated._version, existing.current_version) AS version,
        COUNT(existing._id) over() AS matched,
        COUNT(updated._id) over() AS modified
      FROM existing
      LEFT JOIN updated
      ON existing._id = updated._id;`;
    },
    updateMany: <T>(
      filter: PongoFilter<T> | SQL,
      update: PongoUpdate<T> | SQL,
    ): SQL => {
      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);
      const updateQuery = isSQL(update) ? update : buildUpdateQuery(update);

      return SQL`
      UPDATE ${tableReference}
      SET
        data = ${updateQuery} || jsonb_build_object('_version', (_version + 1)::text),
        _version = _version + 1
      ${where(filterQuery)};`;
    },
    deleteOne: <T>(
      filter: PongoFilter<T> | SQL,
      options?: DeleteOneOptions,
    ): SQL => {
      const expectedVersionUpdate = versionCheckClause(
        tableReference,
        options?.expectedVersion,
      );

      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`
      WITH existing AS (
        SELECT _id
        FROM ${tableReference} ${where(filterQuery)}
        LIMIT 1
      ),
      deleted AS (
        DELETE FROM ${tableReference}
        USING existing
        WHERE ${tableReference}._id = existing._id ${expectedVersionUpdate}
        RETURNING ${tableReference}._id
      )
      SELECT
        existing._id,
        COUNT(existing._id) over() AS matched,
        COUNT(deleted._id) over() AS deleted
      FROM existing
      LEFT JOIN deleted
      ON existing._id = deleted._id;`;
    },
    deleteMany: <T>(filter: PongoFilter<T> | SQL): SQL => {
      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`DELETE FROM ${tableReference} ${where(filterQuery)}`;
    },
    replaceMany: <T>(
      documents: Array<WithIdAndVersion<T>> | Array<WithId<T>>,
    ): SQL => {
      const hasVersions = documents.some(
        (d) => '_version' in d && d._version !== undefined,
      );

      if (hasVersions) {
        const values = SQL.merge(
          documents.map((d) => {
            const expectedVersion = (d as WithIdAndVersion<T>)._version;
            return expectedVersion !== undefined
              ? SQL`(${d._id}::text, ${JSONParam.document(d, serializer)}::jsonb, ${expectedVersion}::bigint)`
              : SQL`(${d._id}::text, ${JSONParam.document(d, serializer)}::jsonb, NULL::bigint)`;
          }),
          ',',
        );
        return SQL`
        WITH replacements(_id, data, expected_version) AS (
          VALUES ${values}
        )
        UPDATE ${tableReference} t
        SET
          data = r.data
            || jsonb_build_object('_id', t._id)
            || jsonb_build_object('_version', (t._version + 1)::text),
          _version = t._version + 1
        FROM replacements r
        WHERE t._id = r._id AND (r.expected_version IS NULL OR t._version = r.expected_version)
        RETURNING t._id, t._version AS version;`;
      }

      const values = SQL.merge(
        documents.map(
          (d) =>
            SQL`(${d._id}::text, ${JSONParam.document(d, serializer)}::jsonb)`,
        ),
        ',',
      );
      return SQL`
      WITH replacements(_id, data) AS (
        VALUES ${values}
      )
      UPDATE ${tableReference} t
      SET
        data = r.data
          || jsonb_build_object('_id', t._id)
          || jsonb_build_object('_version', (t._version + 1)::text),
        _version = t._version + 1
      FROM replacements r
      WHERE t._id = r._id
      RETURNING t._id, t._version AS version;`;
    },
    deleteManyByIds: (ids: Array<{ _id: string; _version?: bigint }>): SQL => {
      const hasVersions = ids.some((d) => d._version !== undefined);

      if (hasVersions) {
        const values = SQL.merge(
          ids.map((d) => SQL`(${d._id}::text, ${d._version ?? 0n}::bigint)`),
          ',',
        );

        return SQL`
        WITH targets(_id, expected_version) AS (
          VALUES ${values}
        ),
        deleted AS (
          DELETE FROM ${tableReference} t
          USING targets r
          WHERE t._id = r._id AND t._version = r.expected_version
          RETURNING t._id
        )
        SELECT r._id,
          CASE WHEN d._id IS NOT NULL THEN 1 ELSE 0 END as deleted
        FROM targets r
        LEFT JOIN deleted d ON r._id = d._id;`;
      }

      const values = SQL.merge(
        ids.map((d) => SQL`(${d._id}::text)`),
        ',',
      );

      return SQL`
      WITH targets(_id) AS (
        VALUES ${values}
      ),
      deleted AS (
        DELETE FROM ${tableReference} t
        USING targets r
        WHERE t._id = r._id
        RETURNING t._id
      )
      SELECT r._id,
        CASE WHEN d._id IS NOT NULL THEN 1 ELSE 0 END as deleted
      FROM targets r
      LEFT JOIN deleted d ON r._id = d._id;`;
    },
    findOne: <T>(filter: PongoFilter<T> | SQL): SQL => {
      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`SELECT data, _id, _version FROM ${tableReference} ${where(filterQuery)} LIMIT 1;`;
    },
    find: <T>(filter: PongoFilter<T> | SQL, options?: FindOptions): SQL => {
      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);
      const query: SQL[] = [];

      query.push(SQL`SELECT data, _id, _version FROM ${tableReference}`);

      query.push(where(filterQuery));

      if (options?.sort && Object.keys(options.sort).length > 0) {
        query.push(SQL`ORDER BY ${orderBy(options.sort)}`);
      }

      query.push(paging(options ?? {}));

      return SQL.merge([...query, SQL`;`]);
    },
    countDocuments: <T>(filter: PongoFilter<T> | SQL): SQL => {
      const filterQuery = SQL.check.isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);
      return SQL`SELECT COUNT(1) as count FROM ${tableReference} ${where(filterQuery)};`;
    },
    aggregate: (
      stages: PongoAggregationStage[],
      targets: PongoLookupTargets,
    ): SQL =>
      aggregateSQL(tableReference, stages, targets, {
        where: (filter) => where(constructFilterQuery(filter, serializer)),
        orderBy,
        paging,
        separateSubquery: SQL`OFFSET 0`,
        lookup: (alias, lookup, target) =>
          lookupDocuments(alias, lookup, target, serializer),
      }),
    drop: (): SQL => SQL`DROP TABLE IF EXISTS ${tableReference}`,
  };
};

const orderBy = (sort: PongoSort): SQL =>
  SQL.merge(
    Object.entries(sort).map(([field, dir]) => {
      const isMetadata = field === '_id' || field === '_version';
      // _id and _version are native columns, not JSON fields.
      // Use -> / #> (returns jsonb) rather than ->> / #>> (returns text) so
      // that numeric fields are sorted numerically, not lexicographically.
      const accessor = isMetadata
        ? SQL`${SQL.plain(field)}`
        : SQL`${SQL.json.field('data', field, { type: SQL.column.type.JSONB() })}`;
      if (isMetadata)
        return dir === 1 ? SQL`${accessor} ASC` : SQL`${accessor} DESC`;
      // Match MongoDB's null ordering: missing/null values sort first on ASC,
      // last on DESC. PostgreSQL's default is the opposite for ASC (NULLS LAST).
      return dir === 1
        ? SQL`${accessor} ASC NULLS FIRST`
        : SQL`${accessor} DESC NULLS LAST`;
    }),
    ',',
  );

const paging = ({ limit, skip }: Pick<FindOptions, 'limit' | 'skip'>): SQL =>
  SQL.merge(
    [
      limit ? SQL`LIMIT ${limit}` : SQL.EMPTY,
      skip ? SQL`OFFSET ${skip}` : SQL.EMPTY,
    ],
    ' ',
  );

const where = (filterQuery: SQL): SQL =>
  SQL.check.isEmpty(filterQuery)
    ? SQL.EMPTY
    : SQL.merge([SQL`WHERE `, filterQuery]);
