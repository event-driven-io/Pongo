import type { JSONSerializer } from '@event-driven-io/dumbo';
import { JSONParam, SQL } from '@event-driven-io/dumbo';
import { PostgreSQLJSON } from '@event-driven-io/dumbo/postgresql';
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

const maxExpandedMembershipValues = 64;
const maxContainmentCandidates = 32;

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

const rangeOperators = ['$gt', '$gte', '$lt', '$lte'] as const;

type RangeOperator = (typeof rangeOperators)[number];

const isRangeOperator = (operator: string): operator is RangeOperator =>
  (rangeOperators as readonly string[]).includes(operator);

export const handleOperators = (
  path: string,
  operators: [string, unknown][],
  serializer: JSONSerializer,
): SQL => {
  const ranges = operators.filter((entry): entry is [RangeOperator, unknown] =>
    isRangeOperator(entry[0]),
  );
  const rangeTypes = new Set(ranges.map(([, value]) => typeof value));
  const canShareCandidates =
    ranges.length > 1 &&
    rangeTypes.size === 1 &&
    (rangeTypes.has('string') || rangeTypes.has('number')) &&
    path !== '_id' &&
    path !== '_version' &&
    !hasNegativeIndex(path);
  const queries = (entries: [string, unknown][]) =>
    entries.map(([operator, value]) =>
      handleOperator(path, operator, value, serializer),
    );
  if (!canShareCandidates) return SQL.merge(queries(operators), ' AND ');
  const bounds = ranges.map(([operator, value]): [string, unknown] => [
    OperatorMap[operator],
    value,
  ]);
  return SQL.merge(
    [
      rangeQuery(path, bounds, serializer),
      ...queries(operators.filter(([operator]) => !isRangeOperator(operator))),
    ],
    ' AND ',
  );
};

const handleDocumentOperator = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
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
      if (isScalar(value) && !hasArrayIndex(path)) {
        const differs = SQL`(${field} @> ${JSONParam.value(value, serializer)}::jsonb) IS NOT TRUE`;
        return path.includes('.')
          ? SQL`(CASE WHEN ${field} IS NULL
              THEN (${equalityMatches(path, value, serializer)}) IS NOT TRUE
              ELSE ${differs} END)`
          : differs;
      }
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
  if (!values.every(isScalar) || hasNegativeIndex(path))
    return SQL`(${SQL.merge(
      values.map((value) => equalityQuery(path, value, serializer)),
      ' OR ',
    )})`;
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const exact = membershipMatches(path, values, serializer);
  const traversed = path.includes('.') && !hasArrayIndex(path);
  if (values.every((value) => typeof value === 'string')) {
    const text = SQL`data #>> ${PostgreSQLJSON.path(path)} ${SQL.collation.Binary}`;
    const arrays = SQL`${text} LIKE ${SQL.literal('[%')}`;
    const others = traversed ? SQL`(${text} IS NULL OR ${arrays})` : arrays;
    return SQL`((${text} = ANY (${values}::text[]) AND jsonb_typeof(${field}) = 'string') OR (${others} AND ${exact}))`;
  }
  const serialized = values.map((value) => serializer.serialize(value));
  const arrays = SQL`${field} > 'true'::jsonb`;
  const others = traversed ? SQL`(${field} IS NULL OR ${arrays})` : arrays;
  return SQL`(${field} = ANY (${serialized}::jsonb[]) OR (${others} AND ${exact}))`;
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

const membershipMatches = (
  path: string,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => membershipQuery(path, '$in', values, serializer, true);

const membershipQuery = (
  path: string,
  operator: '$in' | '$nin',
  values: unknown[],
  serializer: JSONSerializer,
  exactOnly = false,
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
  if (operator === '$nin' || traversePath || exactOnly) return membership;
  if (
    normalizedValues.every(
      (value): value is string => typeof value === 'string',
    )
  )
    return SQL`(${stringCandidates(
      path,
      (text) => SQL`${text} = ANY (${normalizedValues}::text[])`,
    )} AND ${membership})`;
  if (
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
  const jsonCandidates =
    value === null || path.includes('.')
      ? SQL`(${field} IS NULL OR ${candidates})`
      : candidates;
  const positionalCandidates =
    value !== null && typeof value !== 'object' && hasArrayIndex(path)
      ? containmentCandidates(path, [value, [value]], serializer)
      : undefined;
  return SQL`(${SQL.merge(
    [
      jsonCandidates,
      ...(typeof value === 'string'
        ? [stringCandidates(path, (text) => SQL`${text} = ${value}`)]
        : []),
      ...(positionalCandidates ? [positionalCandidates] : []),
      matches,
    ],
    ' AND ',
  )})`;
};

const stringCandidates = (path: string, condition: (text: SQL) => SQL): SQL => {
  const text = SQL`data #>> ${PostgreSQLJSON.path(path)} ${SQL.collation.Binary}`;
  const arrays = SQL`${text} LIKE ${SQL.literal('[%')}`;
  const candidates = SQL`(${condition(text)} OR ${arrays})`;
  return path.includes('.')
    ? SQL`(${text} IS NULL OR ${candidates})`
    : candidates;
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
    const candidates = containmentCandidates(
      path,
      [value, [value]],
      serializer,
    );
    const withCandidates = (exact: SQL) =>
      candidates ? SQL`(${candidates} AND ${exact})` : exact;
    if (hasArrayIndex(path) || !path.includes('.'))
      return withCandidates(matches);
    const traversal = SQL`EXISTS (
      SELECT 1 FROM jsonb_path_query(data, ${jsonPathFor(path)}::jsonpath) AS nested(value)
      WHERE nested.value = ${serializedValue}::jsonb OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(${arrayField(SQL`nested.value`)}) AS elem(value)
        WHERE elem.value = ${serializedValue}::jsonb
      )
    )`;
    return withCandidates(
      hasNegativeIndex(path)
        ? traversal
        : SQL`(${matches} OR (${field} IS NULL AND ${traversal}))`,
    );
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

const elementFilterQuery = createFilterQueryBuilder(handleDocumentOperator);

const elementMatchQuery = (
  path: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const field = PostgreSQLJSON.field(SQL`data`, path);
  const matches = SQL`EXISTS (
    SELECT 1 FROM jsonb_array_elements(${arrayField(field)}) AS element(data)
    WHERE jsonb_typeof(data) = 'object' AND ${elementFilterQuery(value as PongoFilter<PongoDocument>, serializer)}
  )`;
  const candidates = Object.entries(value as Record<string, unknown>)
    .filter(
      ([key, condition]) =>
        !key.startsWith('$') &&
        !key.includes('.') &&
        condition !== null &&
        (typeof condition !== 'object' || condition instanceof Date),
    )
    .flatMap(([key, condition]) => {
      const candidate = containmentCandidates(
        path,
        [[{ [key]: condition }], [{ [key]: [condition] }]],
        serializer,
      );
      return candidate ? [candidate] : [];
    });
  if (hasArrayIndex(path))
    return SQL`(${SQL.merge([...candidates, matches], ' AND ')})`;
  return SQL`(${SQL.merge([SQL`jsonb_typeof(${field}) = 'array'`, ...candidates], ' AND ')} AND ${matches})`;
};

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean';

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

const containmentCandidates = (
  path: string,
  leaves: unknown[],
  serializer: JSONSerializer,
): SQL | undefined => {
  const parts = path.split('.');
  let shapes = leaves;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    shapes = shapes.flatMap((shape) =>
      i === 0
        ? [{ [part]: shape }]
        : [
            { [part]: shape },
            [{ [part]: shape }],
            ...(/^\d+$/.test(part) ? [[shape]] : []),
          ],
    );
    if (shapes.length > maxContainmentCandidates) return undefined;
  }
  return SQL`(${SQL.merge(
    shapes.map(
      (shape) => SQL`data @> ${JSONParam.value(shape, serializer)}::jsonb`,
    ),
    ' OR ',
  )})`;
};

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

const jsonPathMatch = (
  path: string,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const positional = hasArrayIndex(path);
  const source = positional ? PostgreSQLJSON.field(SQL`data`, path) : SQL`data`;
  const jsonPath = positional ? '$' : jsonPathFor(path);
  const serializedValue = serializer.serialize(value);
  const type = value === null ? 'null' : typeof JSON.parse(serializedValue);
  return SQL`${source} @? ${`${jsonPath} ? (@.type() == "${type}" && @ ${comparison} ${serializedValue})`}::jsonpath`;
};

const rangeQuery = (
  path: string,
  bounds: [comparison: string, value: unknown][],
  serializer: JSONSerializer,
): SQL => {
  const matches = SQL.merge(
    bounds.map(([comparison, value]) =>
      jsonPathMatch(path, comparison, value, serializer),
    ),
    ' AND ',
  );
  if (hasNegativeIndex(path)) return matches;
  const field = PostgreSQLJSON.field(SQL`data`, path);
  if (bounds.every(([, value]) => typeof value === 'string')) {
    const text = SQL`data #>> ${PostgreSQLJSON.path(path)} ${SQL.collation.Binary}`;
    const scalar = SQL.merge(
      [
        ...bounds.map(
          ([comparison, value]) =>
            SQL`${text} ${SQL.plain(comparison)} ${value}`,
        ),
        SQL`jsonb_typeof(${field}) = 'string'`,
      ],
      ' AND ',
    );
    const arrays = SQL`${text} LIKE ${SQL.literal('[%')}`;
    const others = path.includes('.')
      ? SQL`(${text} IS NULL OR ${arrays})`
      : arrays;
    return SQL`((${scalar}) OR (${others} AND ${matches}))`;
  }
  if (bounds.every(([, value]) => typeof value === 'number')) {
    const hasLower = bounds.some(([comparison]) => comparison.startsWith('>'));
    const hasUpper = bounds.some(([comparison]) => comparison.startsWith('<'));
    const numbersOnly = hasLower
      ? hasUpper
        ? []
        : [SQL`${field} < 'false'::jsonb`]
      : [SQL`jsonb_typeof(${field}) = 'number'`];
    const scalar = SQL.merge(
      [
        ...bounds.map(
          ([comparison, value]) =>
            SQL`${field} ${SQL.plain(comparison)} ${JSONParam.value(value, serializer)}::jsonb`,
        ),
        ...numbersOnly,
      ],
      ' AND ',
    );
    const arrays = SQL`${field} > 'true'::jsonb`;
    const others = path.includes('.')
      ? SQL`(${field} IS NULL OR ${arrays})`
      : arrays;
    return SQL`((${scalar}) OR (${others} AND ${matches}))`;
  }
  return matches;
};

const jsonPathComparison = (
  path: string,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL =>
  comparison === '=='
    ? jsonPathMatch(path, comparison, value, serializer)
    : rangeQuery(path, [[comparison, value]], serializer);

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
