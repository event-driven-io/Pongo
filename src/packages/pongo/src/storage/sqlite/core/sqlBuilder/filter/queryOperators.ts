import type { JSONSerializer } from '@event-driven-io/dumbo';
import { JSONParam, SQL } from '@event-driven-io/dumbo';
import { SQLiteJSON } from '@event-driven-io/dumbo/sqlite';
import {
  NotImplementedError,
  objectEntries,
  OperatorMap,
} from '../../../../../core';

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
      return SQL`(${handleOperator(path, '$eq', value, serializer)}) IS NOT TRUE`;
    case '$in':
    case '$nin': {
      const membership = membershipQuery(path, value as unknown[], serializer);
      return operator === '$in' ? membership : SQL`(${membership}) IS NOT TRUE`;
    }
    case '$elemMatch':
      return elementMatchQuery(path, value, serializer);
    case '$all': {
      const values = value as unknown[];
      return values.length
        ? SQL`(${SQL.merge(
            values.map((item) => comparisonQuery(path, '=', item, serializer)),
            ' AND ',
          )})`
        : SQL`FALSE`;
    }
    case '$size': {
      const jsonPath = SQLiteJSON.path(path);

      return SQL`CASE WHEN json_type(data, ${jsonPath}) = 'array' THEN json_array_length(json_extract(data, ${jsonPath})) END = ${value}`;
    }
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

const comparisonQuery = (
  path: string,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const jsonPath = SQLiteJSON.path(path);
  const field = SQL`json_extract(data, ${jsonPath})`;
  const fieldType = SQL`json_type(data, ${jsonPath})`;
  return SQL`(${compareValue(field, fieldType, comparison, value, serializer)} OR (
    ${arrayCandidates(field)} AND ${fieldType} = 'array'
    AND EXISTS(SELECT 1 FROM json_each(data, ${jsonPath})
      WHERE ${compareValue(SQL`json_each.value`, SQL`json_each.type`, comparison, value, serializer)})
  ))`;
};

const membershipQuery = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  if (!values.length) {
    return SQL`FALSE`;
  }
  const jsonPath = SQLiteJSON.path(path);
  const field = SQL`json_extract(data, ${jsonPath})`;
  const fieldType = SQL`json_type(data, ${jsonPath})`;
  const serializedValues = JSONParam.value(values, serializer);
  const scalarMembership = SQL`(${field} IN (SELECT value FROM json_each(${serializedValues}))
    AND EXISTS(SELECT 1 FROM json_each(${serializedValues}) AS candidate
      WHERE ${field} = candidate.value
        AND ${matchingJSONTypes(fieldType, SQL`candidate.type`)}))`;
  const fieldMembership = values.includes(null)
    ? SQL`(${field} IS NULL OR ${scalarMembership})`
    : scalarMembership;
  return SQL`(${fieldMembership} OR (
    ${arrayCandidates(field)} AND ${fieldType} = 'array'
    AND EXISTS(SELECT 1 FROM json_each(data, ${jsonPath}) AS element
      JOIN json_each(${serializedValues}) AS candidate
      ON element.value IS candidate.value
        AND ${matchingJSONTypes(SQL`element.type`, SQL`candidate.type`)})
  ))`;
};

const elementMatchQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const element = SQL`CASE WHEN json_each.type = 'object' THEN json_each.value ELSE '{}' END`;
  const subConditions = objectEntries(value as Record<string, unknown>).map(
    ([subKey, subValue]) =>
      compareValue(
        SQL`json_extract(${element}, ${SQLiteJSON.path(subKey)})`,
        SQL`json_type(${element}, ${SQLiteJSON.path(subKey)})`,
        '=',
        subValue,
        serializer,
      ),
  );

  const jsonPath = SQLiteJSON.path(path);
  return SQL`(json_type(data, ${jsonPath}) = 'array' AND EXISTS(
    SELECT 1 FROM json_each(data, ${jsonPath})
    WHERE json_each.type = 'object' AND ${SQL.merge(subConditions, ' AND ')}
  ))`;
};

const matchingJSONTypes = (left: SQL, right: SQL): SQL =>
  SQL`(${left} = ${right} OR (${left} IN ('integer', 'real') AND ${right} IN ('integer', 'real')))`;

const arrayCandidates = (field: SQL): SQL =>
  SQL`${field} >= '[' AND ${field} < ${SQL.literal('\\')}`;

const compareValue = (
  field: SQL,
  fieldType: SQL,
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

  const type = typeof value;
  const matchingType =
    type === 'number'
      ? SQL`${fieldType} IN ('integer', 'real')`
      : type === 'boolean'
        ? SQL`${fieldType} IN ('true', 'false')`
        : type === 'object'
          ? SQL`${fieldType} = ${SQL.literal(Array.isArray(value) ? 'array' : 'object')}`
          : SQL`${fieldType} = 'text'`;
  const parameter =
    type === 'object' ? JSONParam.value(value, serializer) : value;
  return SQL`(${field} ${SQL.plain(comparison)} ${parameter} AND ${matchingType})`;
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
    case '$in': {
      const values = value as unknown[];
      const inClause = SQL.merge(
        values.map((v) => SQL`${v}`),
        ', ',
      );
      return SQL`${SQL.plain(fieldName)} IN (${inClause})`;
    }
    case '$nin': {
      const values = value as unknown[];
      const inClause = SQL.merge(
        values.map((v) => SQL`${v}`),
        ', ',
      );
      return SQL`${SQL.plain(fieldName)} NOT IN (${inClause})`;
    }
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};
