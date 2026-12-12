import type { JSONSerializer } from '@event-driven-io/dumbo';
import {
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
} from '../../../../../core';
import {
  createFilterQueryBuilder,
  maxExpandedAllValues,
} from '../../../../../core/collection/filters/filterQuery';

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

const fieldQuery = (path: string, match: (value: JSONValue) => SQL): SQL => {
  const valuesAt = (source: SQL, fieldPath: string | string[]): SQL => {
    const fieldValue = SQL.json.field(source, fieldPath);
    return SQL`(${match(fieldValue)} OR (${SQL.json.mayBeArray(fieldValue)} AND EXISTS(
        SELECT 1 FROM ${SQL.json.elements(fieldValue, { alias: 'element' })}
        WHERE ${match(SQL.json.element('element'))})))`;
  };
  const direct = valuesAt(SQL`data`, path);
  const parts = path.split('.');
  if (parts.length === 1) return direct;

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

const anyJSONType: JSONValueTypeName[] = [...jsonTypes, 'value_type:json:null'];

const objectOrEmpty = (value: SQLJSONElement | SQLJSONField): SQL =>
  SQL`(CASE WHEN ${SQL.json.isType(value, 'value_type:json:object')} THEN ${value} ELSE ${jsonArray('{}')} END)`;

export const lookupDocuments = (
  alias: string,
  { localField, foreignField, as }: PongoLookup,
  target: SQLTableReference | undefined,
): SQL =>
  withValueAt(
    SQL`${SQL.plain(alias)}.data`,
    as.split('.'),
    target
      ? joinedDocuments(
          localValues(alias, localField),
          foreignField,
          target,
          SQL`${SQL.plain(`${alias}_from`)}`,
        )
      : jsonArray('[]'),
  );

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

  const keys = path.split('.');
  const local = (level: number) => SQL.json.element(`local_${level}`);
  const fields = keys.map((key, level) =>
    SQL.json.field(
      level === 0
        ? SQL`${SQL.plain(alias)}.data`
        : objectOrEmpty(local(level - 1)),
      [key],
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
      fields.map((field) => SQL`${SQL.json.isType(field, anyJSONType)}`),
      ' AND ',
    )})`;
  return SQL`json(COALESCE(NULLIF(${found}, ${jsonArray('[]')}), ${jsonArray('[null]')}))`;
};

const localKey = SQL.json.element('local_key');

const localKeys = (values: SQL, condition: SQL): SQL =>
  SQL`SELECT ${localKey} FROM ${SQL.json.elements(values, { alias: 'local_key' })} WHERE ${condition}`;

const metadataMatches = (
  path: '_id' | '_version',
  values: SQL,
  foreign: SQL,
): SQL =>
  SQL`${foreign}.${SQL.plain(path)} IN (${localKeys(
    values,
    SQL`${SQL.json.isType(
      localKey,
      path === '_id' ? 'value_type:json:string' : 'value_type:json:number',
    )}`,
  )})`;

const joinedDocuments = (
  values: SQL,
  foreignField: string,
  tableReference: SQLTableReference,
  foreign: SQL,
): SQL => {
  const matches = isMetadataPath(foreignField)
    ? metadataMatches(foreignField, values, foreign)
    : foreignValueMatches(
        values,
        foreignField,
        SQL.json.field(SQL`${foreign}.data`, foreignField),
      );
  const joined = SQL.json.merge(
    SQL`${foreign}.data`,
    SQL`json_object('_id', ${foreign}._id, '_version', ${foreign}._version)`,
  );
  return SQL`json((SELECT json_group_array(${joined})
    FROM ${tableReference} AS ${foreign}
    WHERE ${matches}))`;
};

const foreignValueMatches = (
  values: SQL,
  path: string,
  foreignField: SQLJSONField,
): SQL => {
  const exact = fieldQuery(path, (value) => {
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
  const isNull = SQL`${SQL.json.isType(localKey, 'value_type:json:null')}`;
  const mayBeMissing = path.includes('.')
    ? SQL`TRUE`
    : SQL`EXISTS (${localKeys(values, isNull)})`;
  return SQL`(${foreignField} IN (${localKeys(values, SQL`NOT ${isNull}`)})
    OR ${SQL.json.mayBeArray(foreignField)}
    OR (${foreignField} IS NULL AND ${mayBeMissing}))
    AND ${exact}`;
};
