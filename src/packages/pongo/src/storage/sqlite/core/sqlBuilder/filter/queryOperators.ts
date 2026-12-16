import type { JSONSerializer } from '@event-driven-io/dumbo';
import {
  JSONParam,
  SQL,
  SQLJSONField,
  SQLLiteral,
  type JSONValueTypeName,
  type SQLJSONElement,
} from '@event-driven-io/dumbo';
import {
  NotImplementedError,
  OperatorMap,
  type PongoDocument,
  type PongoFilter,
} from '../../../../../core';
import {
  createFilterQueryBuilder,
  maxExpandedAllValues,
} from '../../../../../core/collection/filters/filterQuery';
import { nonNegativeInteger } from '../../../../../core/collection/aggregate';
import {
  hasPosition,
  isPosition,
} from '../../../../../core/collection/fieldPaths';

export const isMetadataPath = (path: string): path is '_id' | '_version' =>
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
      return SQL`CASE WHEN ${SQL.json.isType(field, 'value_type:json:array')} THEN ${SQL.json.arrayLength(field)} END = ${SQLLiteral.from(nonNegativeInteger('$size', value))}`;
    }
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

type JSONValue = SQLJSONField | SQLJSONElement;

export const jsonTypes = [
  'value_type:json:string',
  'value_type:json:number',
  'value_type:json:boolean',
  'value_type:json:array',
  'value_type:json:object',
] as const;

export const anyJSONType = () =>
  [...jsonTypes, 'value_type:json:null'] as const;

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
    SELECT 1 FROM ${SQL.json.elements(SQL.json.knownArray(SQL`${JSONParam.value(values, serializer)}`), { alias: 'required' })}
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
          const membership = SQL`${field} IN (SELECT ${SQL.json.element()} FROM ${SQL.json.elements(SQL.json.knownArray(SQL`${JSON.stringify(group)}`))})`;
          return SQL`(${membership} AND ${SQL.json.isType(field, type)})`;
        }),
        ' OR ',
      )})`,
  );
};

const childOf = (node: JSONValue, part: string): SQLJSONField =>
  SQLJSONField.check(node)
    ? SQL.json.field(SQL`${node.source}`, [...node.path, part])
    : SQL.json.field(SQL`${node}`, [part]);

// SQLite returns extracted JSON as text without spaces, so an object key always appears in it as "key":.
const mayHoldKey = (value: SQLJSONField, key: string): SQL =>
  SQL`instr(${value}, ${`"${key}":`}) > 0`;

export const positionalFieldQuery = (
  path: string,
  match: (value: JSONValue) => SQL,
): SQL => {
  const [first, ...parts] = SQL.json.pathParts(path);
  let aliases = 0;
  const nextAlias = () => `path_${aliases++}`;
  const missingMatches = match(SQL.json.field(SQL`'{}'`, [first!]));
  const leaf = (node: JSONValue, reachedByPosition: boolean): SQL => {
    if (reachedByPosition) return match(node);
    const alias = nextAlias();
    return SQL`(${match(node)} OR (${SQL.json.isType(node, 'value_type:json:array')} AND EXISTS (
      SELECT 1 FROM ${SQL.json.elements(SQL.json.knownArray(node), { alias })}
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
    const containers = SQL.json.asArray(node);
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
    return SQL`(${byName} OR (${isArray} AND ${SQL.json.isType(atPosition, anyJSONType())} AND ${walk(atPosition, level + 1, true)}))`;
  };
  const read = (count: number) =>
    SQL.json.field('data', [first!, ...parts.slice(0, count)]);
  const direct = read(parts.length);
  const parentIsArray = SQL.json.isType(
    read(parts.length - 1),
    'value_type:json:array',
  );
  const directLeaf = isPosition(parts.at(-1)!)
    ? SQL`((${parentIsArray} AND ${leaf(direct, true)}) OR ((${parentIsArray}) IS NOT TRUE AND ${leaf(direct, false)}))`
    : leaf(direct, false);
  const throughElements = parts.flatMap((part, level) => {
    if (!isPosition(part)) return [];
    const alias = nextAlias();
    const element = SQL.json.element(alias);
    return [
      SQL`((${missingMatches} OR ${mayHoldKey(read(level), part)})
        AND ${SQL.json.isType(read(level), 'value_type:json:array')} AND EXISTS (
        SELECT 1 FROM ${SQL.json.elements(SQL.json.knownArray(read(level)), { alias })}
        WHERE ${SQL.json.isType(element, 'value_type:json:object')}
          AND ${walk(SQL.json.field(SQL`${element}`, [part]), level + 1, false)}))`,
    ];
  });
  const found = SQL.json.isType(direct, anyJSONType());
  return SQL`(${SQL.merge(
    [
      SQL`(${directLeaf} AND ((${missingMatches}) IS NOT TRUE OR ${found}))`,
      ...throughElements,
      SQL`((${found}) IS NOT TRUE AND ${walk(SQL.json.field('data', [first!]), 0, false)})`,
    ],
    ' OR ',
  )})`;
};

export const fieldQuery = (
  path: string,
  match: (value: JSONValue) => SQL,
): SQL => {
  const valuesAt = (source: SQL, fieldPath: string | string[]): SQL => {
    const fieldValue = SQL.json.field(source, fieldPath);
    return SQL`(${match(fieldValue)} OR (${SQL.json.mayBeArray(fieldValue)} AND EXISTS(
        SELECT 1 FROM ${SQL.json.elements(SQL.json.knownArray(fieldValue), { alias: 'element' })}
        WHERE ${match(SQL.json.element('element'))})))`;
  };
  const direct = valuesAt(SQL`data`, path);
  const parts = SQL.json.pathParts(path);
  if (parts.length === 1 || hasPosition(path)) return direct;

  const traverse = (source: SQL, level: number): SQL => {
    const fieldPath = [parts[level]!];
    if (level === parts.length - 1) return valuesAt(source, fieldPath);
    const parentName = `parent_${level}`;
    const parent = SQL.json.element(parentName);
    const fieldValue = SQL.json.field(source, fieldPath);
    const isArray = SQL.json.isType(fieldValue, 'value_type:json:array');
    const child = objectOrEmpty(parent);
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
        SELECT ${SQL.json.element()} AS item FROM ${SQL.json.elements(SQL.json.knownArray(field))} WHERE ${SQL.json.isType(SQL.json.element(), 'value_type:json:object')}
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
    typeof value === 'object'
      ? JSONParam.value(value, serializer)
      : SQLLiteral.from(value);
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
      return SQL`${SQL.plain(fieldName)} = ${SQLLiteral.from(value)}`;
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte':
    case '$ne':
      return SQL`${SQL.plain(fieldName)} ${SQL.plain(OperatorMap[operator])} ${SQLLiteral.from(value)}`;
    case '$in':
      return SQL`${SQL.in(fieldName, value as unknown[])}`;
    case '$nin':
      return SQL`NOT ${SQL.in(fieldName, value as unknown[])}`;
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

export const objectOrEmpty = (value: SQLJSONElement | SQLJSONField): SQL =>
  SQL`(CASE WHEN ${SQL.json.isType(value, 'value_type:json:object')} THEN ${value} ELSE ${jsonLiteral('{}')} END)`;

export const jsonLiteral = (json: string): SQL =>
  SQL`${SQL.json.value(SQL.literal(json))}`;
