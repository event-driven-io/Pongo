import type { JSONSerializer } from '@event-driven-io/dumbo';
import { JSONParam, SQL } from '@event-driven-io/dumbo';
import { PostgreSQLJSON } from '@event-driven-io/dumbo/postgresql';
import { NotImplementedError, OperatorMap } from '../../../../../core';
import { maxExpandedAllValues } from '../../../../filterQuery';

const maxExpandedMembershipValues = 64;

export const handleOperator = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (path === '_id' || path === '_version') {
    return handleMetadataOperator(path, operator, value);
  }

  switch (operator) {
    case '$eq':
      return equalityQuery(path, value, serializer);
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte':
      return jsonPathComparison(path, OperatorMap[operator], value, serializer);
    case '$ne': {
      if (hasNegativeIndex(path))
        return SQL`(${equalityMatches(path, value, serializer)}) IS NOT TRUE`;
      const field = PostgreSQLJSON.field(SQL`data`, path);
      return SQL`(CASE WHEN ${field} IS NULL OR ${field} > 'true'::jsonb
        THEN ${equalityMatches(path, value, serializer)}
        ELSE ${field} = ${JSONParam.value(value, serializer)}::jsonb END) IS NOT TRUE`;
    }
    case '$in':
    case '$nin': {
      const values = value as unknown[];
      const membership =
        operator === '$nin' || values.length > maxExpandedMembershipValues
          ? membershipQuery(path, operator, values, serializer)
          : indexedMembershipQuery(path, values, serializer);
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
            values.map((item) => equalityQuery(path, item, serializer)),
            ' AND ',
          )})`
        : SQL`FALSE`;
    }
    case '$size': {
      const field = PostgreSQLJSON.field(SQL`data`, path);
      return SQL`CASE WHEN jsonb_typeof(${field}) = 'array' THEN jsonb_array_length(${field}) END = ${value}`;
    }
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

const indexedMembershipQuery = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  if (!values.length) return SQL`FALSE`;
  if (values.length === 1) return equalityQuery(path, values[0], serializer);
  const serialized = values.map((value) => serializer.serialize(value));
  const normalized = serialized.map((value) => JSON.parse(value) as unknown);
  if (normalized.some((value) => value === null || typeof value === 'object')) {
    return SQL`(${SQL.merge(
      values.map((value) => equalityQuery(path, value, serializer)),
      ' OR ',
    )})`;
  }
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const positional = hasArrayIndex(path);
  const source = positional ? field : SQL`data`;
  const jsonPath = positional ? '$' : jsonPathFor(path);
  const comparisons = normalized
    .map((_value, i) => `@ == ${serialized[i]}`)
    .join(' || ');
  const candidates = SQL`${source} @? ${`${jsonPath} ? (${comparisons})`}::jsonpath`;
  return SQL`(${candidates} AND ${membershipQuery(path, '$in', values, serializer)})`;
};

const allQuery = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const positional = hasArrayIndex(path);
  const source = positional
    ? SQL`SELECT ${field} AS value`
    : SQL`SELECT value FROM jsonb_path_query(data, ${jsonPathFor(path)}::jsonpath) AS path_values(value)`;
  const available = SQL`SELECT nested.value FROM (${source}) AS nested
    UNION ALL SELECT element.value FROM (${source}) AS nested
      CROSS JOIN LATERAL jsonb_array_elements(${arrayField(SQL`nested.value`)}) AS element(value)`;
  const withMissing = values.includes(null)
    ? SQL`${available} UNION ALL SELECT 'null'::jsonb WHERE ${equalityMatches(path, null, serializer)}`
    : available;
  const matches = SQL`NOT EXISTS (
    SELECT value FROM jsonb_array_elements(${JSONParam.value(values, serializer)}::jsonb)
    EXCEPT (${withMissing})
  )`;
  if (positional || hasNegativeIndex(path) || values.some(Array.isArray))
    return SQL`(${equalityQuery(path, values[0], serializer)} AND ${matches})`;
  const candidates = SQL`data @> ${documentAtPath(path, values, serializer)}::jsonb`;
  return path.includes('.')
    ? SQL`((${field} IS NULL OR ${candidates}) AND ${matches})`
    : SQL`(${candidates} AND ${matches})`;
};

const membershipQuery = (
  path: string,
  operator: '$in' | '$nin',
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  if (!values.length) return SQL`FALSE`;
  const serializedValues = serializer.serialize(values);
  const normalizedValues = JSON.parse(serializedValues) as unknown[];
  const arrayValues = normalizedValues.map((value) => JSON.stringify(value));
  const includeStructuredValues = normalizedValues.some(
    (value) => value !== null && typeof value === 'object',
  );
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const traversePath = hasNegativeIndex(path) && !hasArrayIndex(path);
  const matches = (value: SQL): SQL => {
    const direct = SQL`${value} = ANY (membership.candidates)`;
    const elements = SQL`EXISTS (
      SELECT 1 FROM jsonb_array_elements(${arrayField(value)}) AS element(value)
      WHERE element.value = ANY (membership.candidates)
    )`;
    const scalar = includeStructuredValues
      ? direct
      : SQL`(${value} <= 'true'::jsonb AND ${direct})`;
    return SQL`(${scalar} OR (${value} > 'true'::jsonb AND ${elements}))`;
  };
  const alternatives = traversePath ? [] : [matches(field)];
  if (path.includes('.') && !hasArrayIndex(path)) {
    const traversal = SQL`EXISTS (
      SELECT 1 FROM jsonb_path_query(data, ${jsonPathFor(path)}::jsonpath) AS nested(value)
      WHERE ${matches(SQL`nested.value`)}
    )`;
    alternatives.push(
      traversePath ? traversal : SQL`(${field} IS NULL AND ${traversal})`,
    );
  }
  if (normalizedValues.includes(null))
    alternatives.push(equalityMatches(path, null, serializer));
  const membership = SQL`EXISTS (
    SELECT 1 FROM (VALUES (${arrayValues}::jsonb[])) AS membership(candidates)
    WHERE ${SQL.merge(alternatives, ' OR ')}
  )`;
  if (
    operator === '$nin' ||
    traversePath ||
    !normalizedValues.every(
      (value): value is number => typeof value === 'number',
    )
  )
    return membership;
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const value of normalizedValues) {
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }
  const bounds = SQL`((${field} >= ${JSON.stringify(minimum)}::jsonb AND ${field} <= ${JSON.stringify(maximum)}::jsonb) OR ${field} > 'true'::jsonb)`;
  const candidates = path.includes('.')
    ? SQL`(${field} IS NULL OR ${bounds})`
    : bounds;
  return SQL`(${candidates} AND ${membership})`;
};

const equalityQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const matches = equalityMatches(path, value, serializer);
  if (hasNegativeIndex(path)) return matches;
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const candidates = SQL`(${field} = ${JSONParam.value(value, serializer)}::jsonb OR ${field} > 'true'::jsonb)`;
  return value === null || path.includes('.')
    ? SQL`((${field} IS NULL OR ${candidates}) AND ${matches})`
    : SQL`(${candidates} AND ${matches})`;
};

const equalityMatches = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (value !== null && typeof value === 'object') {
    const field = PostgreSQLJSON.field(SQL`data`, path);
    const serializedValue = JSONParam.value(value, serializer);
    const matches = SQL`(${field} = ${serializedValue}::jsonb OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(${arrayField(field)}) AS elem(value)
      WHERE elem.value = ${serializedValue}::jsonb
    ))`;
    if (hasArrayIndex(path)) return matches;
    const candidates = SQL`(data @> ${documentAtPath(path, value, serializer)}::jsonb OR data @> ${documentAtPath(path, [value], serializer)}::jsonb)`;
    return SQL`(${candidates} AND ${matches})`;
  }
  const equality = jsonPathComparison(path, '==', value, serializer);
  if (value !== null) return equality;
  const missing =
    path.includes('.') && !hasArrayIndex(path)
      ? hasNegativeIndex(path)
        ? missingPathQuery(path)
        : SQL`(data #>> ${PostgreSQLJSON.path(path)} IS NULL AND ${missingPathQuery(path)})`
      : SQL`data #>> ${PostgreSQLJSON.path(path)} IS NULL`;
  return SQL`(${missing} OR ${equality})`;
};

const missingPathQuery = (path: string): SQL => {
  let parent = '$';
  let scalarParent: string | undefined;
  const missing: SQL[] = [];
  for (const part of path.split('.')) {
    const key = JSON.stringify(part);
    missing.push(
      SQL`data @? ${`${parent} ? (@.type() == "object" && !exists(@.${key}))`}::jsonpath`,
    );
    if (scalarParent) missing.push(SQL`data @? ${scalarParent}::jsonpath`);
    scalarParent = `${parent} ? (@.type() == "object" && @.${key}.type() != "object" && @.${key}.type() != "array")`;
    parent += `.${key}`;
  }
  return SQL`(${SQL.merge(missing, ' OR ')})`;
};

const elementMatchQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const matches = SQL`EXISTS (
    SELECT 1 FROM jsonb_array_elements(${arrayField(field)}) AS elem(value)
    WHERE elem.value @> ${JSONParam.value(value, serializer)}::jsonb
  )`;
  if (hasArrayIndex(path)) return matches;
  return SQL`(data @> ${documentAtPath(path, [value], serializer)}::jsonb AND ${matches})`;
};

const arrayField = (field: SQL): SQL =>
  SQL`CASE WHEN jsonb_typeof(${field}) = 'array' THEN ${field} ELSE '[]'::jsonb END`;

const hasArrayIndex = (path: string): boolean =>
  path.split('.').some((part) => /^\d+$/.test(part));

const hasNegativeIndex = (path: string): boolean =>
  path.split('.').some((part) => /^-\d+$/.test(part));

const jsonPathFor = (path: string): string =>
  '$' +
  path
    .split('.')
    .map((part) => `.${JSON.stringify(part)}`)
    .join('');

const documentAtPath = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
) =>
  JSONParam.value(
    path
      .split('.')
      .reduceRight<unknown>((nested, key) => ({ [key]: nested }), value),
    serializer,
  );

const jsonPathComparison = (
  path: string,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (comparison !== '==' && typeof value === 'string') {
    return SQL`data #>> ${PostgreSQLJSON.path(path)} ${SQL.plain(comparison)} ${value}`;
  }
  const positional = hasArrayIndex(path);
  const source = positional ? PostgreSQLJSON.field(SQL`data`, path) : SQL`data`;
  const jsonPath = positional ? '$' : jsonPathFor(path);
  const serializedValue = serializer.serialize(value);
  const type = value === null ? 'null' : typeof JSON.parse(serializedValue);
  const matches = SQL`${source} @? ${`${jsonPath} ? (@.type() == "${type}" && @ ${comparison} ${serializedValue})`}::jsonpath`;
  if (
    comparison !== '==' &&
    typeof value === 'number' &&
    !hasNegativeIndex(path)
  ) {
    const field = PostgreSQLJSON.field(SQL`data`, path);
    const candidates = SQL`(${field} ${SQL.plain(comparison)} ${JSONParam.value(value, serializer)}::jsonb OR ${field} > 'true'::jsonb)`;
    const bounds = path.includes('.')
      ? SQL`(${field} IS NULL OR ${candidates})`
      : candidates;
    return SQL`(${bounds} AND ${matches})`;
  }
  return matches;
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
      return SQL`${SQL.plain(fieldName)} = ANY (${value})`;
    case '$nin':
      return SQL`${SQL.plain(fieldName)} != ALL (${value})`;
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};
