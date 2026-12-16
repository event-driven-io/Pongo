import {
  jsonPathIndexOf,
  SQL,
  type SQLTableReference,
} from '@event-driven-io/dumbo';
import type { PongoLookup, PongoLookupTarget } from '../../../../../core';
import type { LookupOrder } from '../../../../../core/collection/aggregate';
import {
  anyJSONType,
  fieldQuery,
  isMetadataPath,
  jsonLiteral,
  objectOrEmpty,
  jsonTypes,
  positionalFieldQuery,
} from '../filter/queryOperators';
import {
  hasPosition,
  isPosition,
} from '../../../../../core/collection/fieldPaths';

export const lookupDocuments = (
  documents: SQL,
  alias: string,
  { localField, foreignField, as }: PongoLookup,
  target: PongoLookupTarget | undefined,
  { orderBy, carried }: LookupOrder,
): SQL => {
  const named = (name: string): SQL => SQL`${SQL.plain(name)}`;
  const row = `${alias}_row`;
  const source = named(row);
  const documentsOf = named(`${alias}_documents`);
  const local = named(`${alias}_local`);
  const keys = named(`${alias}_keys`);
  const pairs = named(`${alias}_pairs`);
  const joined = named(`${alias}_joined`);
  const foreign = named(`${alias}_from`);

  const withJoined = (value: SQL, from: SQL) =>
    SQL`SELECT ${source}._id, ${withValueAt(SQL`${source}.data`, SQL.json.pathParts(as), value)} AS data, ${source}._version${carried ? SQL`, ${source}._order` : SQL.EMPTY}
    FROM ${from}${orderBy ? SQL` ORDER BY ${orderBy}` : SQL.EMPTY}`;

  if (!target)
    return withJoined(jsonLiteral('[]'), SQL`(${documents}) AS ${source}`);

  const { tableReference } = target;

  if (looksUpThroughIndex(foreignField, target))
    return withJoined(
      SQL`json((SELECT json_group_array(${joinedDocument(foreign)})
        FROM ${tableReference} AS ${foreign}
        WHERE ${indexedMatches(foreignField, localValues(row, localField), foreign)}))`,
      SQL`(${documents}) AS ${source}`,
    );

  const localKey = SQL.json.element('local_key');
  const keyType = isMetadataPath(foreignField)
    ? SQL`${SQL.json.isType(localKey, foreignField === '_id' ? 'value_type:json:string' : 'value_type:json:number')}`
    : SQL`NOT ${SQL.json.isType(localKey, 'value_type:json:null')}`;

  return SQL`WITH ${documentsOf} AS MATERIALIZED (${documents}),
    ${local} AS MATERIALIZED (SELECT _id AS local_id, ${localValues(row, localField)} AS local_values FROM ${documentsOf} AS ${source}),
    ${keys} AS MATERIALIZED (SELECT ${local}.local_id, ${local}.local_values, ${localKey} AS key
      FROM ${local}, ${SQL.json.elements(SQL.json.knownArray(SQL`${local}.local_values`), { alias: 'local_key' })}
      WHERE ${keyType}),
    ${pairs} AS (${
      isMetadataPath(foreignField)
        ? metadataPairs(foreignField, keys, tableReference, foreign)
        : documentPairs(foreignField, local, keys, tableReference, foreign)
    })
    ${withJoined(
      SQL`json(COALESCE(${joined}.documents, ${jsonLiteral('[]')}))`,
      SQL`${documentsOf} AS ${source} LEFT JOIN (
        SELECT ${pairs}.local_id, json_group_array(DISTINCT json(${pairs}.document)) AS documents
        FROM ${pairs}
        GROUP BY ${pairs}.local_id
      ) AS ${joined} ON ${joined}.local_id = ${source}._id`,
    )}`;
};

const looksUpThroughIndex = (
  path: string,
  { collection }: PongoLookupTarget,
): boolean =>
  path === '_id' ||
  (!isMetadataPath(path) &&
    !hasPosition(path) &&
    collection !== undefined &&
    jsonPathIndexOf(collection, 'data', path) !== undefined);

const indexedMatches = (path: string, values: SQL, foreign: SQL): SQL => {
  const localKey = SQL.json.element('local_key');
  if (path === '_id')
    return SQL`${foreign}._id IN (${localKeys(values, SQL`${SQL.json.isType(localKey, 'value_type:json:string')}`)})`;
  const foreignField = SQL.json.field(SQL`${foreign}.data`, path);
  return SQL`(${foreignField} IN (${localKeys(values, SQL`NOT ${SQL.json.isType(localKey, 'value_type:json:null')}`)})
    OR ${SQL.json.mayBeArray(foreignField)}
    OR (${foreignField} IS NULL AND ${mayBeMissing(path, values)}))
    AND ${exactMatches(path, values)}`;
};

const metadataPairs = (
  path: '_id' | '_version',
  keys: SQL,
  target: SQLTableReference,
  foreign: SQL,
): SQL =>
  SQL`SELECT ${keys}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${keys} JOIN ${target} AS ${foreign} ON ${foreign}.${SQL.plain(path)} = ${keys}.key
    WHERE ${fewKeys(keys)}`;

const documentPairs = (
  path: string,
  local: SQL,
  keys: SQL,
  target: SQLTableReference,
  foreign: SQL,
): SQL => {
  const foreignField = SQL.json.field(SQL`${foreign}.data`, path);
  const localValues = SQL`${local}.local_values`;
  const byKey = SQL`SELECT ${keys}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${keys} JOIN ${target} AS ${foreign} ON ${foreignField} = ${keys}.key
    WHERE ${fewKeys(keys)} AND ${exactMatches(path, SQL`${keys}.local_values`)}`;
  const byValue = SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)}
    FROM ${target} AS ${foreign} CROSS JOIN ${local}
    WHERE ${
      hasPosition(path)
        ? exactMatches(path, localValues)
        : SQL`(${SQL.json.mayBeArray(foreignField)} OR ${foreignField} IS NULL)
      AND (${SQL.json.mayBeArray(foreignField)} OR ${mayBeMissing(path, localValues)})
      AND ${exactMatches(path, localValues)}`
    }`;
  return SQL`${byKey}
    UNION ALL
    ${byValue}`;
};

const fewKeys = (keys: SQL): SQL =>
  SQL`likelihood(${keys}.local_id IS NOT NULL, 0.0001)`;

const exactMatches = (path: string, values: SQL): SQL => {
  const localKey = SQL.json.element('local_key');
  const query = hasPosition(path) ? positionalFieldQuery : fieldQuery;
  return query(path, (value) => {
    const sameType = SQL.merge(
      jsonTypes.map(
        (type) =>
          SQL`(${SQL.json.isType(value, type)} AND ${SQL.json.isType(localKey, type)})`,
      ),
      ' OR ',
    );
    return SQL`EXISTS (SELECT 1 FROM ${SQL.json.elements(SQL.json.knownArray(values), { alias: 'local_key' })}
      WHERE (${SQL.json.isType(localKey, 'value_type:json:null')} AND ${value} IS NULL)
        OR (${value} = ${localKey} AND (${sameType})))`;
  });
};

const mayBeMissing = (path: string, values: SQL): SQL =>
  path.includes('.')
    ? SQL`TRUE`
    : SQL`EXISTS (${localKeys(values, SQL`${SQL.json.isType(SQL.json.element('local_key'), 'value_type:json:null')}`)})`;

const localKeys = (values: SQL, condition: SQL): SQL =>
  SQL`SELECT ${SQL.json.element('local_key')} FROM ${SQL.json.elements(SQL.json.knownArray(values), { alias: 'local_key' })} WHERE ${condition}`;

const localValues = (alias: string, path: string): SQL => {
  if (path === '_version') return SQL`json_array(${SQL.plain(alias)}._version)`;

  const keys = SQL.json
    .pathParts(path)
    .reduce<string[][]>(
      (levels, key, index) =>
        index > 0 && isPosition(key)
          ? [...levels.slice(0, -1), [...levels.at(-1)!, key]]
          : [...levels, [key]],
      [],
    );
  const local = (level: number) => SQL.json.element(`local_${level}`);
  const fields = keys.map((key, level) =>
    SQL.json.field(
      level === 0
        ? SQL`${SQL.plain(alias)}.data`
        : objectOrEmpty(local(level - 1)),
      key,
    ),
  );
  const found = SQL`(SELECT json_group_array(${SQL.json.of(local(keys.length - 1))})
    FROM ${SQL.merge(
      fields.map(
        (field, level) =>
          SQL`${SQL.json.elements(SQL.json.asArray(field), { alias: `local_${level}` })}`,
      ),
      ', ',
    )}
    WHERE ${SQL.merge(
      fields.map((field) => SQL`${SQL.json.isType(field, anyJSONType())}`),
      ' AND ',
    )})`;
  return SQL`json(COALESCE(NULLIF(${found}, ${jsonLiteral('[]')}), ${jsonLiteral('[null]')}))`;
};

const joinedDocument = (foreign: SQL): SQL =>
  SQL`${SQL.json.merge(
    SQL`${foreign}.data`,
    SQL.json.object({
      _id: SQL`${foreign}._id`,
      _version: SQL`${foreign}._version`,
    }),
  )}`;

const withValueAt = (
  document: SQL,
  [key, ...rest]: readonly string[],
  value: SQL,
): SQL =>
  SQL`${SQL.json.set(
    document,
    [key!],
    rest.length
      ? withValueAt(
          objectOrEmpty(SQL.json.field(document, [key!])),
          rest,
          value,
        )
      : value,
  )}`;
