import {
  jsonPathIndexOf,
  SQL,
  type JSONSerializer,
  type SQLJSONField,
  type SQLTableReference,
} from '@event-driven-io/dumbo';
import type { PongoLookup, PongoLookupTarget } from '../../../../../core';
import type { LookupOrder } from '../../../../../core/collection/aggregate';
import {
  documentField,
  equalityMatches,
  jsonLiteral,
  missingPathQuery,
  type DocumentField,
} from '../filter/queryOperators';
import {
  accessor,
  branchPath,
  expandsLeafArrays,
  pathBranches,
  segmentFilter,
  segmentPath,
} from '../filter/pathBranches';
import { hasPosition } from '../../../../../core/collection/fieldPaths';

export const lookupDocuments = (
  documents: SQL,
  alias: string,
  { localField, foreignField, as }: PongoLookup,
  target: PongoLookupTarget | undefined,
  { orderBy, carried }: LookupOrder,
  serializer: JSONSerializer,
): SQL => {
  const named = (name: string): SQL => SQL`${SQL.plain(name)}`;
  const row = `${alias}_row`;
  const source = named(row);
  const documentsOf = named(`${alias}_documents`);
  const local = named(`${alias}_local`);
  const candidates = named(`${alias}_candidates`);
  const arrayOrMissingCandidates = named(`${alias}_array_or_missing`);
  const pairs = named(`${alias}_pairs`);
  const joined = named(`${alias}_joined`);
  const foreign = named(`${alias}_from`);

  const withJoined = (value: SQL, from: SQL) =>
    SQL`SELECT ${source}._id, ${withValueAt(SQL`${source}.data`, SQL.json.pathParts(as), value)} AS data, ${source}._version${carried ? SQL`, ${source}._order` : SQL.EMPTY}
    FROM ${from}${orderBy ? SQL` ORDER BY ${orderBy}` : SQL.EMPTY}`;

  const joinPairs = (...tables: SQL[]): SQL =>
    SQL`WITH ${SQL.merge(
      [
        SQL`${documentsOf} AS (${documents})`,
        SQL`${local} AS (SELECT _id AS local_id, ${localValues(row, localField)} AS local_values FROM ${documentsOf} AS ${source})`,
        ...tables,
      ],
      ',\n    ',
    )}
    ${withJoined(
      SQL`COALESCE(${joined}.documents, ${jsonLiteral('[]')})`,
      SQL`${documentsOf} AS ${source} LEFT JOIN (
        SELECT ${pairs}.local_id, jsonb_agg(DISTINCT ${pairs}.document) AS documents
        FROM ${pairs}
        GROUP BY ${pairs}.local_id
      ) AS ${joined} ON ${joined}.local_id = ${source}._id`,
    )}`;

  if (!target)
    return withJoined(jsonLiteral('[]'), SQL`(${documents}) AS ${source}`);

  const { tableReference } = target;

  if (foreignField === '_id')
    return withJoined(
      SQL`(SELECT COALESCE(jsonb_agg(${joinedDocument(foreign)}), ${jsonLiteral('[]')})
        FROM ${tableReference} AS ${foreign}
        WHERE ${idMatches(localValues(row, localField), foreign)})`,
      SQL`(${documents}) AS ${source}`,
    );

  if (foreignField === '_version')
    return joinPairs(
      SQL`${pairs} AS (${versionPairs(local, tableReference, foreign)})`,
    );

  if (hasPosition(foreignField))
    return joinPairs(
      SQL`${pairs} AS (${positionalPairs(foreignField, local, tableReference, foreign)})`,
    );

  const readsCandidates = !hasDeclaredIndex(foreignField, target);
  const keyed = readsCandidates ? candidates : SQL`${tableReference}`;
  return joinPairs(
    ...(readsCandidates
      ? [
          SQL`${candidates} AS (${candidateDocuments(foreignField, local, tableReference)})`,
        ]
      : []),
    SQL`${arrayOrMissingCandidates} AS (SELECT _id, data, _version FROM ${keyed} WHERE ${arrayOrMissing(documentField(foreignField))})`,
    SQL`${pairs} AS (${documentPairs(
      foreignField,
      local,
      { keyed, arrayOrMissing: arrayOrMissingCandidates },
      foreign,
      serializer,
    )})`,
  );
};

const idMatches = (values: SQL, foreign: SQL): SQL => {
  const localKey = SQL.json.element('local_key');
  return SQL`${foreign}._id = ANY(ARRAY(SELECT ${SQL.json.field(SQL`${localKey}`, [])} FROM ${SQL.json.elements(SQL.json.knownArray(values), { alias: 'local_key' })} WHERE ${SQL.json.isType(localKey, 'value_type:json:string')}))`;
};

const versionPairs = (
  local: SQL,
  target: SQLTableReference,
  foreign: SQL,
): SQL => {
  const localKey = SQL.json.element('local_key');
  return SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${eachLocalKey(local)}
    JOIN ${target} AS ${foreign} ON ${foreign}._version = CASE WHEN ${SQL.json.isType(localKey, 'value_type:json:number')} THEN ${SQL.json.field(SQL`${localKey}`, [], { type: SQL.column.type.Numeric })} END`;
};

const positionalPairs = (
  path: string,
  local: SQL,
  target: SQLTableReference,
  foreign: SQL,
): SQL => {
  const byValue = SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${target} AS ${foreign}
    CROSS JOIN LATERAL (${positionalValues(path)}) AS path_value
    JOIN (${eachLocalKey(local)})
      ON ${SQL.json.element('path_value')} = ${SQL.json.element('local_key')}`;
  const missingOrNull = SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)}
    FROM ${target} AS ${foreign} JOIN ${local}
      ON ${SQL.json.contains(SQL`${local}.local_values`, '[null]')}
    WHERE (${missingPathQuery(path)} OR ${positionalNullMatch(path)})`;
  return SQL`${byValue}
    UNION ALL
    ${missingOrNull}`;
};

const positionalValues = (path: string): SQL =>
  SQL.merge(
    pathBranches(path)
      .flatMap((segments) => {
        const nodes = branchPath(segments);
        return expandsLeafArrays(segments) ? [nodes, `${nodes}[*]`] : [nodes];
      })
      .map(
        (jsonPath) =>
          SQL`SELECT value FROM ${SQL.json.pathValues('data', jsonPath, { alias: 'path_values' })}`,
      ),
    ' UNION ALL ',
  );

const positionalNullMatch = (path: string): SQL =>
  SQL`(${SQL.merge(
    pathBranches(path).map(([first, ...rest]) => {
      const root = `$${accessor(first!)}`;
      if (!rest.length)
        return SQL`${SQL.json.matchesPath('data', `strict ${root} ? (${isNullAt('@')})`)}`;
      const last = rest.at(-1)!;
      const parentsPath = `${root}${rest
        .slice(0, -1)
        .map((segment, index) => segmentPath(segment, index + 1))
        .join('')}`;
      const jsonPath =
        last.positions.length === 0
          ? `${parentsPath}${segmentPath(last, rest.length)} ? (${isNullAt('@')})`
          : `${parentsPath} ? (${segmentFilter(last, { onRoot: false, leaf: isNullAt })})`;
      return SQL`${SQL.json.matchesPath('data', jsonPath)}`;
    }),
    ' OR ',
  )})`;

const isNullAt = (target: string): string => `${target}.type() == "null"`;

const hasDeclaredIndex = (
  path: string,
  { collection }: PongoLookupTarget,
): boolean =>
  collection !== undefined &&
  jsonPathIndexOf(collection, 'data', path) !== undefined;

const candidateDocuments = (
  path: string,
  local: SQL,
  target: SQLTableReference,
): SQL => {
  const key = documentField(path).text;
  return SQL`SELECT _id, data, _version
    FROM ${target}
    WHERE ${localKeySet(local)} ? (${key})
    OR ${SQL.json.mayBeArray(SQL`COALESCE(${key}, '[')`)}`;
};

const arrayOrMissing = (field: DocumentField): SQL =>
  SQL`(${SQL.json.mayBeArray(field.textField)} OR ${field.text} IS NULL)`;

const documentPairs = (
  path: string,
  local: SQL,
  target: Readonly<{ keyed: SQL; arrayOrMissing: SQL }>,
  foreign: SQL,
  serializer: JSONSerializer,
): SQL => {
  const field = documentField(path);
  const localKey = SQL.json.element('local_key');
  const foreignValue = SQL.json.element('foreign_value');
  const byKey = SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${eachLocalKey(local)}
    JOIN ${target.keyed} AS ${foreign} ON ${field.text} = ${SQL.json.field(SQL`${localKey}`, [])}
    WHERE NOT ${SQL.json.isType(localKey, 'value_type:json:null')} AND ${field.json} = ${localKey}`;
  const byValue = SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)}
    FROM ${target.arrayOrMissing} AS ${foreign}
    CROSS JOIN LATERAL ${SQL.json.elements(SQL.json.knownArray(SQL`${valuesAt(SQL`${foreign}.data`, field)} || ${jsonLiteral('[null]')}`), { alias: 'foreign_value' })}
    JOIN (${eachLocalKey(local)})
      ON ${foreignValue} = ${localKey}
    WHERE ${localKeySet(local)} ? (${SQL.json.field(SQL`${foreignValue}`, [])})
      OR (${SQL.json.isType(foreignValue, 'value_type:json:null')} AND ${equalityMatches(field, null, serializer)})`;
  return SQL`${byKey}
    UNION ALL
    ${byValue}`;
};

const valuesAt = (document: SQL, field: DocumentField): SQL =>
  SQL`jsonb_path_query_array(${document}, ${field.jsonPath}::jsonpath) || jsonb_path_query_array(${document}, ${`${field.jsonPath}[*]`}::jsonpath)`;

const localKeySet = (local: SQL): SQL => {
  const localKey = SQL.json.element('local_key');
  return SQL`(
      SELECT jsonb_object_agg(${SQL.json.field(SQL`${localKey}`, [])}, TRUE)
      FROM ${eachLocalKey(local)}
      WHERE NOT ${SQL.json.isType(localKey, 'value_type:json:null')})`;
};

const localValues = (alias: string, path: string): SQL => {
  if (path === '_version')
    return SQL`jsonb_build_array(${SQL.plain(alias)}._version)`;
  const jsonPaths = hasPosition(path)
    ? pathBranches(path, { numericFieldsInArrays: false }).map(branchPath)
    : [SQL.json.path(path)];
  const values = SQL.merge(
    jsonPaths.map(
      (jsonPath) =>
        SQL`jsonb_path_query_array(${SQL.plain(alias)}.data, ${`${jsonPath}[*]`}::jsonpath)`,
    ),
    ' || ',
  );
  return SQL`COALESCE(NULLIF(${values}, ${jsonLiteral('[]')}), ${jsonLiteral('[null]')})`;
};

const eachLocalKey = (local: SQL): SQL =>
  SQL`${local} CROSS JOIN ${SQL.json.elements(SQL.json.knownArray(SQL`${local}.local_values`), { alias: 'local_key' })}`;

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
          objectOrEmpty(
            SQL.json.field(document, [key!], {
              type: SQL.column.type.JSONB(),
            }),
          ),
          rest,
          value,
        )
      : value,
  )}`;

const objectOrEmpty = (value: SQLJSONField): SQL =>
  SQL`(CASE WHEN ${SQL.json.isType(value, 'value_type:json:object')} THEN ${value} ELSE ${jsonLiteral('{}')} END)`;
