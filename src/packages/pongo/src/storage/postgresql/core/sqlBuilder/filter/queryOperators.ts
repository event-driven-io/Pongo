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

const rangeOperators = ['$gt', '$gte', '$lt', '$lte'] as const;

type RangeOperator = (typeof rangeOperators)[number];

type RangeBound = Readonly<{ operator: RangeOperator; value: unknown }>;

const isRangeOperator = (operator: string): operator is RangeOperator =>
  (rangeOperators as readonly string[]).includes(operator);

type ScalarType = 'string' | 'number';

const scalarTypeOf = (values: readonly unknown[]): ScalarType | undefined => {
  if (!values.length) return undefined;
  if (values.every((value) => typeof value === 'string')) return 'string';
  if (values.every((value) => typeof value === 'number')) return 'number';
  return undefined;
};

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean';

type DocumentField = Readonly<{
  path: string;
  json: SQL;
  text: SQL;
  jsonPath: string;
  isNested: boolean;
  hasArrayIndex: boolean;
  hasNegativeIndex: boolean;
  traversesArrays: boolean;
}>;

const documentField = (path: string): DocumentField => {
  const parts = path.split('.');
  const isNested = parts.length > 1;
  const hasArrayIndex = parts.some((part) => /^\d+$/.test(part));
  return {
    path,
    json: PostgreSQLJSON.field(SQL`data`, path),
    text: SQL`data #>> ${PostgreSQLJSON.path(path)} ${SQL.collation.Binary}`,
    jsonPath: jsonPathFor(path),
    isNested,
    hasArrayIndex,
    hasNegativeIndex: parts.some((part) => /^-\d+$/.test(part)),
    traversesArrays: isNested && !hasArrayIndex,
  };
};

export type DeclaredIndexes = Readonly<{ wholeDocument: boolean }>;

export const noDeclaredIndexes: DeclaredIndexes = { wholeDocument: false };

const isMetadataPath = (path: string): path is '_id' | '_version' =>
  path === '_id' || path === '_version';

export const handleOperator = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL =>
  isMetadataPath(path)
    ? handleMetadataOperator(path, operator, value)
    : handleDocumentOperator(path, operator, value, serializer, indexes);

export const handleOperators = (
  path: string,
  operators: [string, unknown][],
  serializer: JSONSerializer,
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  const bounds = operators.flatMap(([operator, value]): RangeBound[] =>
    isRangeOperator(operator) ? [{ operator, value }] : [],
  );
  const sharesOneRange =
    bounds.length > 1 &&
    !isMetadataPath(path) &&
    scalarTypeOf(bounds.map(({ value }) => value)) !== undefined;
  const queries = (entries: [string, unknown][]) =>
    entries.map(([operator, value]) =>
      handleOperator(path, operator, value, serializer, indexes),
    );
  if (!sharesOneRange) return SQL.merge(queries(operators), ' AND ');
  return SQL.merge(
    [
      rangeQuery(documentField(path), bounds, serializer),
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
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  const field = documentField(path);
  switch (operator) {
    case '$eq':
      return equalityQuery(field, value, serializer);
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte':
      return rangeQuery(field, [{ operator, value }], serializer);
    case '$ne':
      return notEqualQuery(field, value, serializer);
    case '$in':
      return inQuery(field, value as unknown[], serializer, indexes);
    case '$nin':
      return SQL`(${exactMembership(field, value as unknown[], serializer)}) IS NOT TRUE`;
    case '$elemMatch':
      return elementMatchQuery(field, value, serializer);
    case '$all':
      return allQuery(field, value as unknown[], serializer);
    case '$size':
      return SQL`CASE WHEN jsonb_typeof(${field.json}) = 'array' THEN jsonb_array_length(${field.json}) END = ${value}`;
    default:
      throw new NotImplementedError(`Unsupported operator: ${operator}`);
  }
};

const scalarOrExact = (scalar: SQL, nonScalar: SQL, exact: SQL): SQL =>
  SQL`((${scalar}) OR (${nonScalar} AND ${exact}))`;

const orMissing = (field: DocumentField, extracted: SQL, condition: SQL) =>
  field.traversesArrays
    ? SQL`(${extracted} IS NULL OR ${condition})`
    : condition;

const nonScalarText = (field: DocumentField): SQL =>
  orMissing(field, field.text, SQL`${field.text} LIKE ${SQL.literal('[%')}`);

const nonScalarJson = (field: DocumentField): SQL =>
  orMissing(field, field.json, SQL`${field.json} > 'true'::jsonb`);

const equalityQuery = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const exact = equalityMatches(field, value, serializer);
  if (field.hasNegativeIndex) return exact;
  const valueOrNonScalar = SQL`(${field.json} = ${JSONParam.value(value, serializer)}::jsonb OR ${field.json} > 'true'::jsonb)`;
  const candidates = [
    value === null || field.traversesArrays
      ? SQL`(${field.json} IS NULL OR ${valueOrNonScalar})`
      : valueOrNonScalar,
  ];
  if (typeof value === 'string')
    candidates.push(SQL`(${field.text} = ${value} OR ${nonScalarText(field)})`);
  if (value !== null && typeof value !== 'object' && field.hasArrayIndex) {
    const positional = containmentCandidates(
      field.path,
      [value, [value]],
      serializer,
    );
    if (positional) candidates.push(positional);
  }
  return SQL`(${SQL.merge([...candidates, exact], ' AND ')})`;
};

const notEqualQuery = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (field.hasNegativeIndex)
    return SQL`(${equalityMatches(field, value, serializer)}) IS NOT TRUE`;
  const serializedValue = JSONParam.value(value, serializer);
  if (isScalar(value) && !field.hasArrayIndex) {
    const differs = SQL`(${field.json} @> ${serializedValue}::jsonb) IS NOT TRUE`;
    return field.traversesArrays
      ? SQL`(CASE WHEN ${field.json} IS NULL
          THEN (${equalityMatches(field, value, serializer)}) IS NOT TRUE
          ELSE ${differs} END)`
      : differs;
  }
  return SQL`(CASE WHEN ${field.json} IS NULL OR ${field.json} > 'true'::jsonb
    THEN ${equalityMatches(field, value, serializer)}
    ELSE ${field.json} = ${serializedValue}::jsonb END) IS NOT TRUE`;
};

const rangeQuery = (
  field: DocumentField,
  bounds: RangeBound[],
  serializer: JSONSerializer,
): SQL => {
  const exact = SQL.merge(
    bounds.map(({ operator, value }) =>
      jsonPathMatch(field, OperatorMap[operator], value, serializer),
    ),
    ' AND ',
  );
  if (field.hasNegativeIndex) return exact;
  switch (scalarTypeOf(bounds.map(({ value }) => value))) {
    case 'string':
      return scalarOrExact(
        stringRange(field, bounds),
        nonScalarText(field),
        exact,
      );
    case 'number':
      return scalarOrExact(
        numberRange(field, bounds, serializer),
        nonScalarJson(field),
        exact,
      );
    default:
      return exact;
  }
};

const stringRange = (field: DocumentField, bounds: RangeBound[]): SQL =>
  SQL.merge(
    [
      ...bounds.map(
        ({ operator, value }) =>
          SQL`${field.text} ${SQL.plain(OperatorMap[operator])} ${value}`,
      ),
      SQL`jsonb_typeof(${field.json}) = 'string'`,
    ],
    ' AND ',
  );

const numberRange = (
  field: DocumentField,
  bounds: RangeBound[],
  serializer: JSONSerializer,
): SQL => {
  const comparisons = bounds.map(
    ({ operator, value }) =>
      SQL`${field.json} ${SQL.plain(OperatorMap[operator])} ${JSONParam.value(value, serializer)}::jsonb`,
  );
  const hasLower = bounds.some(
    ({ operator }) => operator === '$gt' || operator === '$gte',
  );
  const hasUpper = bounds.some(
    ({ operator }) => operator === '$lt' || operator === '$lte',
  );
  const sortsBelowBooleans = SQL`${field.json} < 'false'::jsonb`;
  const isNumber = SQL`jsonb_typeof(${field.json}) = 'number'`;
  const numbersOnly =
    hasLower && hasUpper ? [] : hasLower ? [sortsBelowBooleans] : [isNumber];
  return SQL.merge([...comparisons, ...numbersOnly], ' AND ');
};

const inQuery = (
  field: DocumentField,
  values: unknown[],
  serializer: JSONSerializer,
  indexes: DeclaredIndexes,
): SQL => {
  if (values.length > maxExpandedMembershipValues)
    return largeInQuery(field, values, serializer);
  if (!values.length) return SQL`FALSE`;
  if (values.length === 1) return equalityQuery(field, values[0], serializer);
  if (!values.every(isScalar) || field.hasNegativeIndex)
    return SQL`(${SQL.merge(
      values.map((value) => equalityQuery(field, value, serializer)),
      ' OR ',
    )})`;
  const membership = scalarMembership(field, values, serializer);
  if (!indexes.wholeDocument || field.hasArrayIndex) return membership;
  const anyValue = values
    .map((value) => `@ == ${serializer.serialize(value)}`)
    .join(' || ');
  return SQL`(data @? ${`${field.jsonPath} ? (${anyValue})`}::jsonpath AND ${membership})`;
};

const scalarMembership = (
  field: DocumentField,
  values: (string | number | boolean)[],
  serializer: JSONSerializer,
): SQL => {
  const exact = exactMembership(field, values, serializer);
  if (scalarTypeOf(values) === 'string')
    return scalarOrExact(
      SQL`${field.text} = ANY (${values}::text[]) AND jsonb_typeof(${field.json}) = 'string'`,
      nonScalarText(field),
      exact,
    );
  const serialized = values.map((value) => serializer.serialize(value));
  return scalarOrExact(
    SQL`${field.json} = ANY (${serialized}::jsonb[])`,
    nonScalarJson(field),
    exact,
  );
};

const largeInQuery = (
  field: DocumentField,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  const exact = exactMembership(field, values, serializer);
  if (field.hasNegativeIndex && !field.hasArrayIndex) return exact;
  const normalized = normalizedValues(values, serializer);
  switch (scalarTypeOf(normalized)) {
    case 'string':
      return SQL`((${field.text} = ANY (${normalized}::text[]) OR ${nonScalarText(field)}) AND ${exact})`;
    case 'number': {
      const numbers = normalized as number[];
      const minimum = numbers.reduce((min, value) => Math.min(min, value));
      const maximum = numbers.reduce((max, value) => Math.max(max, value));
      const between = SQL`${field.json} >= ${JSON.stringify(minimum)}::jsonb AND ${field.json} <= ${JSON.stringify(maximum)}::jsonb`;
      return SQL`(${orMissing(field, field.json, SQL`((${between}) OR ${field.json} > 'true'::jsonb)`)} AND ${exact})`;
    }
    default:
      return exact;
  }
};

const normalizedValues = (
  values: unknown[],
  serializer: JSONSerializer,
): unknown[] => JSON.parse(serializer.serialize(values)) as unknown[];

const exactMembership = (
  field: DocumentField,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  if (!values.length) return SQL`FALSE`;
  const normalized = normalizedValues(values, serializer);
  const includesStructuredValues = normalized.some(
    (value) => value !== null && typeof value === 'object',
  );
  const directFieldIsUnusable = field.hasNegativeIndex && !field.hasArrayIndex;
  const matches = (value: SQL): SQL => {
    const direct = SQL`${value} = ANY (membership.candidates)`;
    const elements = SQL`EXISTS (
      SELECT 1 FROM jsonb_array_elements(${arrayOrEmpty(value)}) AS element(value)
      WHERE element.value = ANY (membership.candidates)
    )`;
    const scalar = includesStructuredValues
      ? direct
      : SQL`(${value} <= 'true'::jsonb AND ${direct})`;
    return SQL`(${scalar} OR (${value} > 'true'::jsonb AND ${elements}))`;
  };
  const alternatives = directFieldIsUnusable ? [] : [matches(field.json)];
  if (field.traversesArrays) {
    const traversal = SQL`EXISTS (
      SELECT 1 FROM jsonb_path_query(data, ${field.jsonPath}::jsonpath) AS nested(value)
      WHERE ${matches(SQL`nested.value`)}
    )`;
    alternatives.push(
      directFieldIsUnusable
        ? traversal
        : SQL`(${field.json} IS NULL AND ${traversal})`,
    );
  }
  if (normalized.includes(null))
    alternatives.push(equalityMatches(field, null, serializer));
  return SQL`EXISTS (
    SELECT 1 FROM (VALUES (${normalized.map((value) => JSON.stringify(value))}::jsonb[])) AS membership(candidates)
    WHERE ${SQL.merge(alternatives, ' OR ')}
  )`;
};

const allQuery = (
  field: DocumentField,
  required: unknown[],
  serializer: JSONSerializer,
): SQL => {
  const values = [
    ...new Map(
      required.map((item) => [serializer.serialize(item), item]),
    ).values(),
  ];
  if (!values.length) return SQL`FALSE`;
  if (values.length <= maxExpandedAllValues)
    return SQL`(${SQL.merge(
      values.map((item) => equalityQuery(field, item, serializer)),
      ' AND ',
    )})`;
  const source = field.hasArrayIndex
    ? SQL`SELECT ${field.json} AS value`
    : SQL`SELECT value FROM jsonb_path_query(data, ${field.jsonPath}::jsonpath) AS path_values(value)`;
  const available = SQL`SELECT nested.value FROM (${source}) AS nested
    UNION ALL SELECT element.value FROM (${source}) AS nested
      CROSS JOIN LATERAL jsonb_array_elements(${arrayOrEmpty(SQL`nested.value`)}) AS element(value)`;
  const withMissing = values.includes(null)
    ? SQL`${available} UNION ALL SELECT 'null'::jsonb WHERE ${equalityMatches(field, null, serializer)}`
    : available;
  const exact = SQL`NOT EXISTS (
    SELECT value FROM jsonb_array_elements(${JSONParam.value(values, serializer)}::jsonb)
    EXCEPT (${withMissing})
  )`;
  if (
    field.hasArrayIndex ||
    field.hasNegativeIndex ||
    values.some(Array.isArray)
  )
    return SQL`(${equalityQuery(field, values[0], serializer)} AND ${exact})`;
  const candidates = SQL`data @> ${documentAtPath(field.path, values, serializer)}::jsonb`;
  return SQL`(${orMissing(field, field.json, candidates)} AND ${exact})`;
};

const equalityMatches = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (value !== null && typeof value === 'object')
    return structuredEqualityMatches(field, value, serializer);
  const equality = jsonPathMatch(field, '==', value, serializer);
  if (value !== null) return equality;
  const missingLeaf = SQL`data #>> ${PostgreSQLJSON.path(field.path)} IS NULL`;
  const missing = !field.traversesArrays
    ? missingLeaf
    : field.hasNegativeIndex
      ? missingPathQuery(field.path)
      : SQL`(${missingLeaf} AND ${missingPathQuery(field.path)})`;
  return SQL`(${missing} OR ${equality})`;
};

const structuredEqualityMatches = (
  field: DocumentField,
  value: object,
  serializer: JSONSerializer,
): SQL => {
  const serializedValue = JSONParam.value(value, serializer);
  const matches = SQL`(${field.json} = ${serializedValue}::jsonb OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(${arrayOrEmpty(field.json)}) AS elem(value)
    WHERE elem.value = ${serializedValue}::jsonb
  ))`;
  const candidates = containmentCandidates(
    field.path,
    [value, [value]],
    serializer,
  );
  const withCandidates = (exact: SQL) =>
    candidates ? SQL`(${candidates} AND ${exact})` : exact;
  if (!field.traversesArrays) return withCandidates(matches);
  const traversal = SQL`EXISTS (
    SELECT 1 FROM jsonb_path_query(data, ${field.jsonPath}::jsonpath) AS nested(value)
    WHERE nested.value = ${serializedValue}::jsonb OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(${arrayOrEmpty(SQL`nested.value`)}) AS elem(value)
      WHERE elem.value = ${serializedValue}::jsonb
    )
  )`;
  return withCandidates(
    field.hasNegativeIndex
      ? traversal
      : SQL`(${matches} OR (${field.json} IS NULL AND ${traversal}))`,
  );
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
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const exact = SQL`EXISTS (
    SELECT 1 FROM jsonb_array_elements(${arrayOrEmpty(field.json)}) AS element(data)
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
        field.path,
        [[{ [key]: condition }], [{ [key]: [condition] }]],
        serializer,
      );
      return candidate ? [candidate] : [];
    });
  if (field.hasArrayIndex)
    return SQL`(${SQL.merge([...candidates, exact], ' AND ')})`;
  return SQL`(${SQL.merge([SQL`jsonb_typeof(${field.json}) = 'array'`, ...candidates], ' AND ')} AND ${exact})`;
};

const arrayOrEmpty = (value: SQL): SQL =>
  SQL`CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END`;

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
  field: DocumentField,
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const source = field.hasArrayIndex ? field.json : SQL`data`;
  const jsonPath = field.hasArrayIndex ? '$' : field.jsonPath;
  const serializedValue = serializer.serialize(value);
  const type = value === null ? 'null' : typeof JSON.parse(serializedValue);
  return SQL`${source} @? ${`${jsonPath} ? (@.type() == "${type}" && @ ${comparison} ${serializedValue})`}::jsonpath`;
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
