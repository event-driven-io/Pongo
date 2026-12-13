import type { JSONSerializer } from '@event-driven-io/dumbo';
import {
  jsonPathIndexOf,
  JSONParam,
  SQL,
  type JSONValueTypeName,
  type SQLJSONElement,
  type SQLJSONField,
  type SQLTableReference,
} from '@event-driven-io/dumbo';
import {
  NotImplementedError,
  OperatorMap,
  type PongoDocument,
  type PongoFilter,
  type PongoLookup,
  type PongoLookupTarget,
} from '../../../../../core';
import {
  createFilterQueryBuilder,
  maxExpandedAllValues,
} from '../../../../../core/collection/filters/filterQuery';
import type { LookupOrder } from '../../../../../core/collection/aggregate';

const isMetadataPath = (path: string): path is '_id' | '_version' =>
  path === '_id' || path === '_version';

export const handleOperator = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (isMetadataPath(path)) {
    return handleMetadataOperator(path, operator, value);
  }
  return handleDocumentOperator(path, operator, value, serializer);
};

const handleDocumentOperator = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  switch (operator) {
    case '$eq':
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte':
      return comparisonQuery(
        path,
        operator === '$eq' ? '=' : OperatorMap[operator],
        value,
        serializer,
      );
    case '$ne':
      return SQL`(${handleDocumentOperator(path, '$eq', value, serializer)}) IS NOT TRUE`;
    case '$in':
    case '$nin': {
      const membership = membershipQuery(path, value as unknown[], serializer);
      return operator === '$in' ? membership : SQL`(${membership}) IS NOT TRUE`;
    }
    case '$elemMatch':
      return elementMatchQuery(path, value, serializer);
    case '$all': {
      const values = [
        ...new Map(
          (value as unknown[]).map((item) => [
            serializer.serialize(item),
            item,
          ]),
        ).values(),
      ];
      if (values.length > maxExpandedAllValues)
        return allQuery(path, values, serializer);
      return values.length
        ? SQL`(${SQL.merge(
            values.map((item) => comparisonQuery(path, '=', item, serializer)),
            ' AND ',
          )})`
        : SQL`FALSE`;
    }
    case '$size': {
      const field = SQL.json.field('data', path);
      return SQL`CASE WHEN ${SQL.json.isType(field, 'value_type:json:array')} THEN ${SQL.json.arrayLength(field)} END = ${value}`;
    }
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

type JSONValue = SQLJSONField | SQLJSONElement;

const jsonTypes = [
  'value_type:json:string',
  'value_type:json:number',
  'value_type:json:boolean',
  'value_type:json:array',
  'value_type:json:object',
] as const;

const allQuery = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  const fieldValue = SQL.json.field('data', path);
  const field = SQL`${fieldValue}`;
  const required = SQL.json.element('required');
  const requiredMatch = fieldQuery(path, (value) => {
    const sameType = SQL.merge(
      jsonTypes.map(
        (type) =>
          SQL`(${SQL.json.isType(value, type)} AND ${SQL.json.isType(required, type)})`,
      ),
      ' OR ',
    );
    const typedEquality = SQL`(${value} = ${required} AND (${sameType}))`;
    return SQL`((${SQL.json.isType(required, 'value_type:json:null')} AND ${value} IS NULL) OR ${typedEquality})`;
  });
  const matches = SQL`NOT EXISTS (
    SELECT 1 FROM ${SQL.json.elements(SQL`${JSONParam.value(values, serializer)}`, { alias: 'required' })}
    WHERE (${requiredMatch}) IS NOT TRUE
  )`;
  const length = SQL`CASE WHEN ${SQL.json.isType(fieldValue, 'value_type:json:array')} THEN ${SQL.json.arrayLength(fieldValue)} END`;
  const candidates = SQL`(${SQL.json.mayBeArray(fieldValue)} AND ${length} >= ${values.length - 1})`;
  return path.includes('.')
    ? SQL`((${field} IS NULL OR ${candidates}) AND ${matches})`
    : SQL`(${candidates} AND ${matches})`;
};

const comparisonQuery = (
  path: string,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  return fieldQuery(path, (field) =>
    compareValue(field, comparison, value, serializer),
  );
};

const membershipQuery = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  if (!values.length) {
    return SQL`FALSE`;
  }
  const groups = new Map<JSONValueTypeName | 'null', unknown[]>();
  for (const value of JSON.parse(serializer.serialize(values)) as unknown[]) {
    const type = value === null ? 'null' : jsonTypeOf(value)!;
    const group = groups.get(type) ?? [];
    group.push(value);
    groups.set(type, group);
  }
  return fieldQuery(
    path,
    (field) =>
      SQL`(${SQL.merge(
        [...groups].map(([type, group]) => {
          if (type === 'null') return SQL`${field} IS NULL`;
          const membership = SQL`${field} IN (SELECT ${SQL.json.element()} FROM ${SQL.json.elements(SQL`${JSON.stringify(group)}`)})`;
          return SQL`(${membership} AND ${SQL.json.isType(field, type)})`;
        }),
        ' OR ',
      )})`,
  );
};

const isPosition = (part: string): boolean => /^[0-9]+$/.test(part);

const hasPosition = (path: string): boolean =>
  path.split('.').slice(1).some(isPosition);

const childOf = (node: JSONValue, part: string): SQLJSONField =>
  node.sqlTokenType === 'SQL_JSON_FIELD'
    ? SQL.json.field(SQL`${node.source}`, [...node.path, part])
    : SQL.json.field(SQL`${node}`, [part]);

// SQLite returns extracted JSON as text without spaces, so an object key always appears in it as "key":.
const mayHoldKey = (value: SQLJSONField, key: string): SQL =>
  SQL`instr(${value}, ${`"${key}":`}) > 0`;

const positionalFieldQuery = (
  path: string,
  match: (value: JSONValue) => SQL,
  { expandsArrays }: { expandsArrays: boolean } = { expandsArrays: true },
): SQL => {
  const [first, ...parts] = path.split('.');
  const anyJSONType = [...jsonTypes, 'value_type:json:null'] as const;
  let aliases = 0;
  const nextAlias = () => `path_${aliases++}`;
  const missingMatches = match(SQL.json.field(SQL`'{}'`, [first!]));
  const leaf = (node: JSONValue, reachedByPosition: boolean): SQL => {
    if (!expandsArrays || reachedByPosition) return match(node);
    const alias = nextAlias();
    return SQL`(${match(node)} OR (${SQL.json.isType(node, 'value_type:json:array')} AND EXISTS (
      SELECT 1 FROM ${SQL.json.elements(node, { alias })}
      WHERE ${match(SQL.json.element(alias))})))`;
  };
  const walk = (
    node: JSONValue,
    level: number,
    reachedByPosition: boolean,
  ): SQL => {
    if (level === parts.length) return leaf(node, reachedByPosition);
    const part = parts[level]!;
    const alias = nextAlias();
    const element = SQL.json.element(alias);
    const isArray = SQL.json.isType(node, 'value_type:json:array');
    const containers = SQL`CASE WHEN ${isArray} THEN ${node} ELSE json_array(${node}) END`;
    const missing = reachedByPosition ? SQL`FALSE` : missingMatches;
    const isContainer = SQL.json.isType(node, [
      'value_type:json:array',
      'value_type:json:object',
    ]);
    const byName = SQL`((${isContainer} AND EXISTS (
        SELECT 1 FROM ${SQL.json.elements(containers, { alias })}
        WHERE ${SQL.json.isType(element, 'value_type:json:object')}
          AND ${walk(SQL.json.field(SQL`${element}`, [part]), level + 1, false)}))
      OR (${missing} AND (${isContainer}) IS NOT TRUE))`;
    if (!isPosition(part)) return byName;
    const atPosition = childOf(node, part);
    return SQL`(${byName} OR (${isArray} AND ${SQL.json.isType(atPosition, anyJSONType)} AND ${walk(atPosition, level + 1, true)}))`;
  };
  const read = (count: number) =>
    SQL.json.field('data', [first!, ...parts.slice(0, count)]);
  const direct = read(parts.length);
  const parentIsArray = SQL.json.isType(
    read(parts.length - 1),
    'value_type:json:array',
  );
  const directLeaf =
    expandsArrays && isPosition(parts.at(-1)!)
      ? SQL`((${parentIsArray} AND ${leaf(direct, true)}) OR ((${parentIsArray}) IS NOT TRUE AND ${leaf(direct, false)}))`
      : leaf(direct, false);
  const throughElements = parts.flatMap((part, level) => {
    if (!isPosition(part)) return [];
    const alias = nextAlias();
    const element = SQL.json.element(alias);
    return [
      SQL`((${missingMatches} OR ${mayHoldKey(read(level), part)})
        AND ${SQL.json.isType(read(level), 'value_type:json:array')} AND EXISTS (
        SELECT 1 FROM ${SQL.json.elements(read(level), { alias })}
        WHERE ${SQL.json.isType(element, 'value_type:json:object')}
          AND ${walk(SQL.json.field(SQL`${element}`, [part]), level + 1, false)}))`,
    ];
  });
  const found = SQL.json.isType(direct, anyJSONType);
  return SQL`(${SQL.merge(
    [
      SQL`(${directLeaf} AND ((${missingMatches}) IS NOT TRUE OR ${found}))`,
      ...throughElements,
      SQL`((${found}) IS NOT TRUE AND ${walk(SQL.json.field('data', [first!]), 0, false)})`,
    ],
    ' OR ',
  )})`;
};

const fieldQuery = (path: string, match: (value: JSONValue) => SQL): SQL => {
  const valuesAt = (source: SQL, fieldPath: string | string[]): SQL => {
    const fieldValue = SQL.json.field(source, fieldPath);
    return SQL`(${match(fieldValue)} OR (${SQL.json.mayBeArray(fieldValue)} AND EXISTS(
        SELECT 1 FROM ${SQL.json.elements(fieldValue, { alias: 'element' })}
        WHERE ${match(SQL.json.element('element'))})))`;
  };
  const direct = valuesAt(SQL`data`, path);
  const parts = path.split('.');
  if (parts.length === 1 || hasPosition(path)) return direct;

  const traverse = (source: SQL, level: number): SQL => {
    const fieldPath = [parts[level]!];
    if (level === parts.length - 1) return valuesAt(source, fieldPath);
    const parentName = `parent_${level}`;
    const parent = SQL.json.element(parentName);
    const fieldValue = SQL.json.field(source, fieldPath);
    const isArray = SQL.json.isType(fieldValue, 'value_type:json:array');
    const child = SQL`CASE WHEN ${SQL.json.isType(parent, 'value_type:json:object')} THEN ${parent} ELSE '{}' END`;
    return SQL`EXISTS(SELECT 1 FROM ${SQL.json.elements(
      SQL.json.asArray(fieldValue),
      { alias: parentName },
    )} WHERE ((${isArray}) IS NOT TRUE OR ${SQL.json.isType(parent, 'value_type:json:object')}) AND ${traverse(child, level + 1)})`;
  };
  const fieldValue = SQL.json.field('data', path);
  const field = SQL`${fieldValue}`;
  return SQL`((${match(fieldValue)} OR ${SQL.json.mayBeArray(fieldValue)} OR ${field} IS NULL)
    AND CASE WHEN ${field} IS NULL THEN ${traverse(SQL`data`, 0)} ELSE ${direct} END)`;
};

const elementFilterQuery = <T>(
  filter: PongoFilter<T>,
  serializer: JSONSerializer,
): SQL => createFilterQueryBuilder(handleDocumentOperator)(filter, serializer);

const elementMatchQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const field = SQL.json.field('data', path);
  return SQL`(${SQL.json.isType(field, 'value_type:json:array')} AND EXISTS(
    SELECT 1 FROM (
      SELECT item AS data FROM (
        SELECT ${SQL.json.element()} AS item FROM ${SQL.json.elements(field)} WHERE ${SQL.json.isType(SQL.json.element(), 'value_type:json:object')}
      )
    )
    WHERE ${elementFilterQuery(value as PongoFilter<PongoDocument>, serializer)}
  ))`;
};

const jsonTypeOf = (value: unknown): JSONValueTypeName | undefined => {
  if (Array.isArray(value)) return 'value_type:json:array';
  switch (typeof value) {
    case 'object':
      return 'value_type:json:object';
    case 'string':
      return 'value_type:json:string';
    case 'number':
      return 'value_type:json:number';
    case 'boolean':
      return 'value_type:json:boolean';
    default:
      return undefined;
  }
};

const compareValue = (
  field: JSONValue,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (value instanceof Date) {
    value = value.toISOString();
  }
  if (value === null) {
    return comparison === '=' ? SQL`${field} IS NULL` : SQL`FALSE`;
  }

  const type = jsonTypeOf(value);
  if (type === undefined) return SQL`FALSE`;
  const parameter =
    typeof value === 'object' ? JSONParam.value(value, serializer) : value;
  const comparisonQuery = SQL`${field} ${SQL.plain(comparison)} ${parameter}`;
  return SQL`(${comparisonQuery} AND ${SQL.json.isType(field, type)})`;
};

const handleMetadataOperator = (
  fieldName: string,
  operator: string,
  value: unknown,
): SQL => {
  switch (operator) {
    case '$eq':
      return SQL`${SQL.plain(fieldName)} = ${value}`;
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte':
    case '$ne':
      return SQL`${SQL.plain(fieldName)} ${SQL.plain(OperatorMap[operator])} ${value}`;
    case '$in':
      return SQL`${SQL.in(fieldName, value as unknown[])}`;
    case '$nin':
      return SQL`NOT ${SQL.in(fieldName, value as unknown[])}`;
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

const jsonArray = (json: string): SQL =>
  SQL`${SQL.json.value(SQL.literal(json))}`;

const objectOrEmpty = (value: SQLJSONElement | SQLJSONField): SQL =>
  SQL`(CASE WHEN ${SQL.json.isType(value, 'value_type:json:object')} THEN ${value} ELSE ${jsonArray('{}')} END)`;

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
    SQL`SELECT ${source}._id, ${withValueAt(SQL`${source}.data`, as.split('.'), value)} AS data, ${source}._version${carried ? SQL`, ${source}._order` : SQL.EMPTY}
    FROM ${from}${orderBy ? SQL` ORDER BY ${orderBy}` : SQL.EMPTY}`;

  if (!target)
    return SQL`${withJoined(jsonArray('[]'), SQL`(${documents}) AS ${source}`)}`;

  if (looksUpThroughIndex(foreignField, target))
    return SQL`${withJoined(
      SQL`json((SELECT json_group_array(${joinedDocument(foreign)})
        FROM ${target.tableReference} AS ${foreign}
        WHERE ${indexedMatches(foreignField, localValues(row, localField), foreign)}))`,
      SQL`(${documents}) AS ${source}`,
    )}`;

  const localKey = SQL.json.element('local_key');
  const keyType = isMetadataPath(foreignField)
    ? SQL`${SQL.json.isType(localKey, foreignField === '_id' ? 'value_type:json:string' : 'value_type:json:number')}`
    : SQL`NOT ${SQL.json.isType(localKey, 'value_type:json:null')}`;

  return SQL`WITH ${documentsOf} AS MATERIALIZED (${documents}),
    ${local} AS MATERIALIZED (SELECT _id AS local_id, ${localValues(row, localField)} AS local_values FROM ${documentsOf} AS ${source}),
    ${keys} AS MATERIALIZED (SELECT ${local}.local_id, ${local}.local_values, ${localKey} AS key
      FROM ${local}, ${SQL.json.elements(SQL`${local}.local_values`, { alias: 'local_key' })}
      WHERE ${keyType}),
    ${pairs} AS (${
      isMetadataPath(foreignField)
        ? SQL`SELECT ${keys}.local_id, ${joinedDocument(foreign)} AS document
          FROM ${keys} JOIN ${target.tableReference} AS ${foreign} ON ${foreign}.${SQL.plain(foreignField)} = ${keys}.key
          WHERE ${fewKeys(keys)}`
        : documentPairs(
            foreignField,
            local,
            keys,
            target.tableReference,
            foreign,
          )
    })
    ${withJoined(
      SQL`json(COALESCE(${joined}.documents, ${jsonArray('[]')}))`,
      SQL`${documentsOf} AS ${source} LEFT JOIN (
        SELECT ${pairs}.local_id, json_group_array(DISTINCT json(${pairs}.document)) AS documents
        FROM ${pairs}
        GROUP BY ${pairs}.local_id
      ) AS ${joined} ON ${joined}.local_id = ${source}._id`,
    )}`;
};

const withValueAt = (
  document: SQL,
  [key, ...rest]: string[],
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

const localValues = (alias: string, path: string): SQL => {
  if (path === '_version') return SQL`json_array(${SQL.plain(alias)}._version)`;

  const keys = path
    .split('.')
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
      fields.map(
        (field) =>
          SQL`${SQL.json.isType(field, [...jsonTypes, 'value_type:json:null'])}`,
      ),
      ' AND ',
    )})`;
  return SQL`json(COALESCE(NULLIF(${found}, ${jsonArray('[]')}), ${jsonArray('[null]')}))`;
};

const localKeys = (values: SQL, condition: SQL): SQL =>
  SQL`SELECT ${SQL.json.element('local_key')} FROM ${SQL.json.elements(values, { alias: 'local_key' })} WHERE ${condition}`;

const joinedDocument = (foreign: SQL): SQL =>
  SQL`${SQL.json.merge(
    SQL`${foreign}.data`,
    SQL`json_object('_id', ${foreign}._id, '_version', ${foreign}._version)`,
  )}`;

const fewKeys = (keys: SQL): SQL =>
  SQL`likelihood(${keys}.local_id IS NOT NULL, 0.0001)`;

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
    return SQL`EXISTS (SELECT 1 FROM ${SQL.json.elements(values, { alias: 'local_key' })}
      WHERE (${SQL.json.isType(localKey, 'value_type:json:null')} AND ${value} IS NULL)
        OR (${value} = ${localKey} AND (${sameType})))`;
  });
};

const mayBeMissing = (path: string, values: SQL): SQL =>
  path.includes('.')
    ? SQL`TRUE`
    : SQL`EXISTS (${localKeys(values, SQL`${SQL.json.isType(SQL.json.element('local_key'), 'value_type:json:null')}`)})`;

const documentPairs = (
  path: string,
  local: SQL,
  keys: SQL,
  target: SQLTableReference,
  foreign: SQL,
): SQL => {
  const foreignField = SQL.json.field(SQL`${foreign}.data`, path);
  const localValues = SQL`${local}.local_values`;
  return SQL`SELECT ${keys}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${keys} JOIN ${target} AS ${foreign} ON ${foreignField} = ${keys}.key
    WHERE ${fewKeys(keys)} AND ${exactMatches(path, SQL`${keys}.local_values`)}
    UNION ALL
    SELECT ${local}.local_id, ${joinedDocument(foreign)}
    FROM ${target} AS ${foreign} CROSS JOIN ${local}
    WHERE ${
      hasPosition(path)
        ? exactMatches(path, localValues)
        : SQL`(${SQL.json.mayBeArray(foreignField)} OR ${foreignField} IS NULL)
      AND (${SQL.json.mayBeArray(foreignField)} OR ${mayBeMissing(path, localValues)})
      AND ${exactMatches(path, localValues)}`
    }`;
};
