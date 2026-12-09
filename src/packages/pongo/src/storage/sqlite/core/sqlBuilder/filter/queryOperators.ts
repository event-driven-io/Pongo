import type { JSONSerializer } from '@event-driven-io/dumbo';
import { JSONParam, SQL } from '@event-driven-io/dumbo';
import { SQLiteJSON } from '@event-driven-io/dumbo/sqlite';
import {
  NotImplementedError,
  OperatorMap,
  type PongoDocument,
  type PongoFilter,
} from '../../../../../core';
import {
  createFilterQueryBuilder,
  maxExpandedAllValues,
} from '../../../../filterQuery';

export const handleOperator = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (path === '_id' || path === '_version') {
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
      const jsonPath = SQLiteJSON.path(path);

      return SQL`CASE WHEN json_type(data, ${jsonPath}) = 'array' THEN json_array_length(json_extract(data, ${jsonPath})) END = ${value}`;
    }
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

const allQuery = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  const field = SQL`json_extract(data, ${SQLiteJSON.path(path)})`;
  const requiredMatch = fieldQuery(path, (value, type) => {
    const equality = SQL`${value} = required.value`;
    const typedEquality = SQL`(${equality} AND (
        ${type} = required.type OR (${type} IN ('integer', 'real') AND required.type IN ('integer', 'real'))
      ))`;
    return SQL`((required.type = 'null' AND ${value} IS NULL) OR ${typedEquality})`;
  });
  const matches = SQL`NOT EXISTS (
    SELECT 1 FROM json_each(${JSONParam.value(values, serializer)}) AS required
    WHERE (${requiredMatch}) IS NOT TRUE
  )`;
  const length = SQL`CASE WHEN json_type(data, ${SQLiteJSON.path(path)}) = 'array' THEN json_array_length(${field}) END`;
  const candidates = SQL`(${arrayCandidates(field)} AND ${length} >= ${values.length - 1})`;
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
  return fieldQuery(path, (field, fieldType) =>
    compareValue(field, fieldType, comparison, value, serializer),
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
  const groups = new Map<string, unknown[]>();
  for (const value of JSON.parse(serializer.serialize(values)) as unknown[]) {
    const type =
      value === null
        ? 'null'
        : Array.isArray(value)
          ? 'array'
          : typeof value === 'string'
            ? 'text'
            : typeof value;
    const group = groups.get(type) ?? [];
    group.push(value);
    groups.set(type, group);
  }
  return fieldQuery(
    path,
    (field, fieldType) =>
      SQL`(${SQL.merge(
        [...groups].map(([type, group]) => {
          if (type === 'null') return SQL`${field} IS NULL`;
          const membership = SQL`${field} IN (SELECT value FROM json_each(${JSON.stringify(group)}))`;
          return SQL`(${membership} AND ${matchesType(fieldType, type)})`;
        }),
        ' OR ',
      )})`,
  );
};

const fieldQuery = (
  path: string,
  match: (field: SQL, fieldType: SQL) => SQL,
): SQL => {
  const valuesAt = (
    source: SQL,
    jsonPath: ReturnType<typeof SQLiteJSON.path>,
  ): SQL => {
    const field = SQL`json_extract(${source}, ${jsonPath})`;
    const fieldType = SQL`json_type(${source}, ${jsonPath})`;
    return SQL`(${match(field, fieldType)} OR (${arrayCandidates(field)} AND EXISTS(
        SELECT 1 FROM json_each(${source}, ${jsonPath}) AS element
        WHERE ${match(SQL`element.value`, SQL`element.type`)})))`;
  };
  const direct = valuesAt(SQL`data`, SQLiteJSON.path(path));
  const parts = path.split('.');
  if (parts.length === 1) return direct;

  const traverse = (source: SQL, level: number): SQL => {
    const jsonPath = SQLiteJSON.path([parts[level]!]);
    if (level === parts.length - 1) return valuesAt(source, jsonPath);
    const parent = SQL.identifier(`parent_${level}`);
    const field = SQL`json_extract(${source}, ${jsonPath})`;
    const fieldType = SQL`json_type(${source}, ${jsonPath})`;
    const child = SQL`CASE WHEN ${parent}.type = 'object' THEN ${parent}.value ELSE '{}' END`;
    return SQL`EXISTS(SELECT 1 FROM json_each(
      CASE WHEN ${fieldType} = 'array' THEN ${field} ELSE json_array(${field}) END
    ) AS ${parent} WHERE (${fieldType} IS NOT 'array' OR ${parent}.type = 'object') AND ${traverse(child, level + 1)})`;
  };
  const field = SQL`json_extract(data, ${SQLiteJSON.path(path)})`;
  const fieldType = SQL`json_type(data, ${SQLiteJSON.path(path)})`;
  return SQL`((${match(field, fieldType)} OR ${arrayCandidates(field)} OR ${field} IS NULL)
    AND CASE WHEN ${field} IS NULL THEN ${traverse(SQL`data`, 0)} ELSE ${direct} END)`;
};

const elementFilterQuery = createFilterQueryBuilder(handleDocumentOperator);

const elementMatchQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const jsonPath = SQLiteJSON.path(path);
  return SQL`(json_type(data, ${jsonPath}) = 'array' AND EXISTS(
    SELECT 1 FROM (
      SELECT item AS data FROM (
        SELECT value AS item FROM json_each(data, ${jsonPath}) WHERE type = 'object'
      )
    )
    WHERE ${elementFilterQuery(value as PongoFilter<PongoDocument>, serializer)}
  ))`;
};

const arrayCandidates = (field: SQL): SQL =>
  SQL`${field} >= '[' AND ${field} < ${SQL.literal('\\')}`;

const matchesType = (fieldType: SQL, type: string): SQL => {
  if (type === 'number') return SQL`${fieldType} IN ('integer', 'real')`;
  if (type === 'boolean') return SQL`${fieldType} IN ('true', 'false')`;
  return SQL`${fieldType} = ${SQL.literal(type)}`;
};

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
  const parameter =
    type === 'object' ? JSONParam.value(value, serializer) : value;
  const comparisonQuery = SQL`${field} ${SQL.plain(comparison)} ${parameter}`;
  const matchingType = matchesType(
    fieldType,
    type === 'object'
      ? Array.isArray(value)
        ? 'array'
        : 'object'
      : type === 'string'
        ? 'text'
        : type,
  );
  return SQL`(${comparisonQuery} AND ${matchingType})`;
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
