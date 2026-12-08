import type { JSONSerializer } from '@event-driven-io/dumbo';
import { JSONParam, SQL } from '@event-driven-io/dumbo';
import { PostgreSQLJSON } from '@event-driven-io/dumbo/postgresql';
import { NotImplementedError, OperatorMap } from '../../../../../core';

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
    case '$ne':
      return SQL`(${handleOperator(path, '$eq', value, serializer)}) IS NOT TRUE`;
    case '$in':
    case '$nin': {
      const values = value as unknown[];
      const membership = values.length
        ? SQL`(${SQL.merge(
            values.map((v) => handleOperator(path, '$eq', v, serializer)),
            ' OR ',
          )})`
        : SQL`FALSE`;
      return operator === '$in' ? membership : SQL`(${membership}) IS NOT TRUE`;
    }
    case '$elemMatch':
      return elementMatchQuery(path, value, serializer);
    case '$all': {
      const values = value as unknown[];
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

const equalityQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const matches = equalityMatches(path, value, serializer);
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
      ? SQL`(data #>> ${PostgreSQLJSON.path(path)} IS NULL AND ${missingPathQuery(path)})`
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
  const jsonPath = positional
    ? '$'
    : '$' +
      path
        .split('.')
        .map((part) => `.${JSON.stringify(part)}`)
        .join('');
  const serializedValue = serializer.serialize(value);
  const type = value === null ? 'null' : typeof JSON.parse(serializedValue);
  const matches = SQL`${source} @? ${`${jsonPath} ? (@.type() == "${type}" && @ ${comparison} ${serializedValue})`}::jsonpath`;
  if (comparison !== '==' && typeof value === 'number') {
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
