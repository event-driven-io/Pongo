import {
  createTableSQL,
  isSQL,
  JSONParam,
  SQL,
  SQLLiteral,
  type JSONSerializer,
} from '@event-driven-io/dumbo';
import {
  expectedVersionPredicate,
  type PongoAggregationStage,
  type PongoLookupTargets,
  type PongoSort,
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
} from '../../../../core';
import {
  aggregateSQL,
  nonNegativeInteger,
} from '../../../../core/collection/aggregate';
import { constructFilterQuery } from './filter';
import { lookupDocuments } from './lookup';
import { buildUpdateQuery } from './update';

const versionCheckClause = (
  expectedVersion: ExpectedDocumentVersion | undefined,
): SQL => {
  const predicate = expectedVersionPredicate(expectedVersion);
  return predicate.operator === 'none'
    ? SQL.EMPTY
    : SQL`AND _version = ${SQLLiteral.from(predicate.value)}`;
};

const withMetadata = (
  data: SQL,
  metadata: Readonly<{ _id?: SQL; _version: SQL }>,
): SQL => SQL`${SQL.json.merge(data, SQL.json.object(metadata))}`;

export const sqliteSQLBuilder = (
  collection: PongoCollectionComponent,
  serializer: JSONSerializer,
): PongoCollectionSQLBuilder => {
  const tableReference = collection.fullName;

  return {
    createCollection: (): SQL[] => [createTableSQL(collection)],
    insertOne: <T>(document: OptionalUnlessRequiredIdAndVersion<T>): SQL => {
      const serialized = JSONParam.document(document, serializer);
      const id = document._id;
      const version = document._version ?? 1n;

      return SQL`
      INSERT OR IGNORE INTO ${tableReference} (_id, data, _version)
      VALUES (${SQLLiteral.from(id)}, ${serialized}, ${SQLLiteral.from(version)})
      RETURNING _id;`;
    },
    insertMany: <T>(
      documents: OptionalUnlessRequiredIdAndVersion<T>[],
    ): SQL => {
      const values = SQL.merge(
        documents.map(
          (doc) =>
            SQL`(${SQLLiteral.from(doc._id)}, ${JSONParam.document(doc, serializer)}, ${SQLLiteral.from(doc._version ?? 1n)})`,
        ),
        ',',
      );

      return SQL`
      INSERT OR IGNORE INTO ${tableReference} (_id, data, _version) VALUES ${values}
      RETURNING _id;`;
    },
    insertOrReplace: <T>(documents: Array<WithId<T>>): SQL => {
      const col = tableReference;
      const values = SQL.merge(
        documents.map(
          (d) =>
            SQL`(${SQLLiteral.from(d._id)}, ${withMetadata(SQL`${JSONParam.document(d, serializer)}`, { _id: SQL`${SQLLiteral.from(d._id)}`, _version: SQL`'1'` })}, 1)`,
        ),
        ',',
      );

      return SQL`
      INSERT INTO ${col} (_id, data, _version)
      VALUES ${values}
      ON CONFLICT(_id) DO UPDATE SET
        data = ${withMetadata(SQL`excluded.data`, { _id: SQL`${col}._id`, _version: SQL`cast(${col}._version + 1 as TEXT)` })},
        _version = ${col}._version + 1,
        _updated = datetime('now')
      RETURNING _id, cast(_version as TEXT) as version, (_version = 1) as inserted;`;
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
          ${newId}
        ) AS _id
      )
      INSERT INTO ${col} (_id, data, _version)
      SELECT
        target._id,
        ${withMetadata(SQL`${JSONParam.document(document, serializer)}`, { _id: SQL`target._id`, _version: SQL`'1'` })},
        1
      FROM target
      WHERE 1 = 1
      ON CONFLICT(_id) DO UPDATE SET
        data = ${withMetadata(SQL`excluded.data`, { _id: SQL`${col}._id`, _version: SQL`cast(${col}._version + 1 as TEXT)` })},
        _version = ${col}._version + 1,
        _updated = datetime('now')
      RETURNING _id, cast(_version as TEXT) as version, (_version = 1) as inserted;`;
    },
    updateOne: <T>(
      filter: PongoFilter<T> | SQL,
      update: PongoUpdate<T> | SQL,
      options?: UpdateOneOptions,
    ): SQL => {
      const expectedVersionCheck = versionCheckClause(options?.expectedVersion);

      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);
      const updateQuery = isSQL(update) ? update : buildUpdateQuery(update);

      return SQL`
      UPDATE ${tableReference}
      SET
        data = ${withMetadata(updateQuery, { _id: SQL`_id`, _version: SQL`cast(_version + 1 as TEXT)` })},
        _version = _version + 1,
        _updated = datetime('now')
      WHERE _id = (
        SELECT _id FROM ${tableReference}
        ${where(filterQuery)}
        LIMIT 1
      ) ${expectedVersionCheck}
      RETURNING
        _id,
        cast(_version as TEXT) as version,
        1 as matched,
        1 as modified;`;
    },
    replaceOne: <T>(
      filter: PongoFilter<T> | SQL,
      document: WithoutId<T>,
      options?: ReplaceOneOptions,
    ): SQL => {
      const expectedVersionCheck = versionCheckClause(options?.expectedVersion);

      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`
      UPDATE ${tableReference}
      SET
        data = ${withMetadata(SQL`${JSONParam.document(document, serializer)}`, { _id: SQL`_id`, _version: SQL`cast(_version + 1 as TEXT)` })},
        _version = _version + 1,
        _updated = datetime('now')
      WHERE _id = (
        SELECT _id FROM ${tableReference}
        ${where(filterQuery)}
        LIMIT 1
      ) ${expectedVersionCheck}
      RETURNING
        _id,
        cast(_version as TEXT) AS version,
        1 AS matched,
        1 AS modified;`;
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
        data = ${withMetadata(updateQuery, { _version: SQL`cast(_version + 1 as TEXT)` })},
        _version = _version + 1,
        _updated = datetime('now')
      ${where(filterQuery)}
      RETURNING _id;`;
    },
    deleteOne: <T>(
      filter: PongoFilter<T> | SQL,
      options?: DeleteOneOptions,
    ): SQL => {
      const expectedVersionCheck = versionCheckClause(options?.expectedVersion);

      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`
      DELETE FROM ${tableReference}
      WHERE _id = (
        SELECT _id FROM ${tableReference}
        ${where(filterQuery)}
        LIMIT 1
      ) ${expectedVersionCheck}
      RETURNING
        _id,
        1 AS matched,
        1 AS deleted;`;
    },
    deleteMany: <T>(filter: PongoFilter<T> | SQL): SQL => {
      const filterQuery = isSQL(filter)
        ? filter
        : constructFilterQuery(filter, serializer);

      return SQL`DELETE FROM ${tableReference} ${where(filterQuery)} RETURNING _id`;
    },
    replaceMany: <T>(
      documents: Array<WithIdAndVersion<T>> | Array<WithId<T>>,
    ): SQL => {
      const col = tableReference;
      const hasVersions = documents.some(
        (d) => '_version' in d && d._version !== undefined,
      );

      if (hasVersions) {
        const values = SQL.merge(
          documents.map((d) => {
            const expectedVersion = (d as WithIdAndVersion<T>)._version;
            return expectedVersion !== undefined
              ? SQL`(${SQLLiteral.from(d._id)}, ${JSONParam.document(d, serializer)}, ${SQLLiteral.from(expectedVersion)})`
              : SQL`(${SQLLiteral.from(d._id)}, ${JSONParam.document(d, serializer)}, NULL)`;
          }),
          ',',
        );
        return SQL`
        WITH replacements(_id, data, expected_version) AS (
          VALUES ${values}
        )
        UPDATE ${col}
        SET
          data = ${withMetadata(SQL`r.data`, { _id: SQL`${col}._id`, _version: SQL`cast(${col}._version + 1 as TEXT)` })},
          _version = ${col}._version + 1,
          _updated = datetime('now')
        FROM replacements r
        WHERE ${col}._id = r._id AND (r.expected_version IS NULL OR ${col}._version = r.expected_version)
        RETURNING ${col}._id, cast(${col}._version as TEXT) as version;`;
      }

      const values = SQL.merge(
        documents.map(
          (d) =>
            SQL`(${SQLLiteral.from(d._id)}, ${JSONParam.document(d, serializer)})`,
        ),
        ',',
      );
      return SQL`
      WITH replacements(_id, data) AS (
        VALUES ${values}
      )
      UPDATE ${col}
      SET
        data = ${withMetadata(SQL`r.data`, { _id: SQL`${col}._id`, _version: SQL`cast(${col}._version + 1 as TEXT)` })},
        _version = ${col}._version + 1,
        _updated = datetime('now')
      FROM replacements r
      WHERE ${col}._id = r._id
      RETURNING ${col}._id, cast(${col}._version as TEXT) as version;`;
    },
    deleteManyByIds: (ids: Array<{ _id: string; _version?: bigint }>): SQL => {
      const hasVersions = ids.some((d) => d._version !== undefined);

      if (hasVersions) {
        const values = SQL.merge(
          ids.map(
            (d) =>
              SQL`(${SQLLiteral.from(d._id)}, ${SQLLiteral.from(d._version ?? 0n)})`,
          ),
          ',',
        );

        return SQL`
        WITH targets(_id, expected_version) AS (
          VALUES ${values}
        )
        DELETE FROM ${tableReference}
        WHERE _id IN (SELECT _id FROM targets)
          AND _version = (SELECT expected_version FROM targets WHERE targets._id = ${tableReference}._id)
        RETURNING _id;`;
      }

      const idList = SQL.merge(
        ids.map((d) => SQL`${SQLLiteral.from(d._id)}`),
        ',',
      );

      return SQL`
      DELETE FROM ${tableReference}
      WHERE _id IN (${idList})
      RETURNING _id;`;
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
        separateSubquery: SQL`LIMIT -1`,
        lookup: (documents, alias, lookup, target, order) =>
          lookupDocuments(documents, alias, lookup, target, order),
      }),
    drop: (): SQL => SQL`DROP TABLE IF EXISTS ${tableReference}`,
  };
};

const orderBy = (sort: PongoSort): SQL =>
  SQL.merge(
    Object.entries(sort).map(([field, dir]) => {
      // _id and _version are native columns, not JSON fields.
      const isMetadata = field === '_id' || field === '_version';
      const accessor = isMetadata
        ? SQL`${SQL.identifier(field)}`
        : SQL`${SQL.json.field('data', field)}`;
      return dir === 1 ? SQL`${accessor} ASC` : SQL`${accessor} DESC`;
    }),
    ',',
  );

const paging = ({ limit, skip }: Pick<FindOptions, 'limit' | 'skip'>): SQL => {
  if (limit !== undefined) nonNegativeInteger('limit', limit);
  if (skip !== undefined) nonNegativeInteger('skip', skip);
  return SQL.merge(
    [
      limit
        ? SQL`LIMIT ${SQLLiteral.from(limit)}`
        : skip
          ? SQL`LIMIT -1`
          : SQL.EMPTY,
      skip ? SQL`OFFSET ${SQLLiteral.from(skip)}` : SQL.EMPTY,
    ],
    ' ',
  );
};

const where = (filterQuery: SQL): SQL =>
  SQL.check.isEmpty(filterQuery)
    ? SQL.EMPTY
    : SQL.merge([SQL`WHERE `, filterQuery]);
