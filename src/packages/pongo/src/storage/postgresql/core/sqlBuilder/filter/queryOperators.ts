import type { JSONSerializer } from '@event-driven-io/dumbo';
import {
  jsonDocumentIndexOf,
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
  type PongoCollectionComponent,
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

const isScalarValue = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean';

type DocumentField = Readonly<{
  path: string;
  jsonField: SQLJSONField;
  textField: SQLJSONField;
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
  const jsonField = SQL.json.field('data', path, {
    type: SQL.column.type.JSONB(),
  });
  const textField = SQL.json.field('data', path, {
    collation: SQL.collation.Binary,
  });
  return {
    path,
    jsonField,
    textField,
    json: SQL`${jsonField}`,
    text: SQL`${textField}`,
    jsonPath: SQL.json.path(path),
    isNested,
    hasArrayIndex,
    hasNegativeIndex: parts.some((part) => /^-\d+$/.test(part)),
    traversesArrays: isNested && !hasArrayIndex,
  };
};

export type DeclaredIndexes = Readonly<{
  wholeDocument: boolean;
  indexedPath: (path: string) => boolean;
}>;

export const noDeclaredIndexes: DeclaredIndexes = {
  wholeDocument: false,
  indexedPath: () => false,
};

export const declaredIndexesOf = (
  collection: PongoCollectionComponent,
): DeclaredIndexes => {
  const hasCustomIndex = Object.values(collection.indexes).some(
    (index) => index.sql !== undefined,
  );
  return {
    wholeDocument: jsonDocumentIndexOf(collection, 'data') !== undefined,
    indexedPath: (path) =>
      hasCustomIndex || jsonPathIndexOf(collection, 'data', path) !== undefined,
  };
};

const mayUseIndex = (field: DocumentField, indexes: DeclaredIndexes) =>
  indexes.wholeDocument || indexes.indexedPath(field.path);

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
      rangeQuery(documentField(path), bounds, serializer, indexes),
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
      return isEmbeddedDocument(value) &&
        !field.isNested &&
        !mayUseIndex(field, indexes)
        ? scannedDocumentEquality(field, value, serializer)
        : equalityQuery(field, value, serializer, indexes);
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte':
      return rangeQuery(field, [{ operator, value }], serializer, indexes);
    case '$ne':
      return notEqualQuery(field, value, serializer);
    case '$in':
      return inQuery(field, value as unknown[], serializer, indexes);
    case '$nin':
      return notInQuery(field, value as unknown[], serializer);
    case '$elemMatch':
      return elementMatchQuery(field, value, serializer);
    case '$all':
      return allQuery(field, value as unknown[], serializer);
    case '$size':
      return field.hasArrayIndex
        ? positionalMatch(
            field.path,
            (target) =>
              `${target}.type() == "array" && ${target}.size() == ${serializer.serialize(value)}`,
            {
              expandsArrays: false,
              ...(value !== 1
                ? {
                    fieldLeaf: `.size() ? (@ == ${serializer.serialize(value)})`,
                  }
                : {}),
            },
          )
        : SQL`CASE WHEN ${SQL.json.isType(field.json, 'value_type:json:array')} THEN ${SQL.json.arrayLength(field.json)} END = ${value}`;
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

const isContainer = (value: SQL): SQL =>
  SQL`${SQL.json.isType(value, ['value_type:json:array', 'value_type:json:object'], { indexable: true })}`;

const isScalar = (value: SQL): SQL =>
  SQL`${SQL.json.isType(
    value,
    [
      'value_type:json:null',
      'value_type:json:string',
      'value_type:json:number',
      'value_type:json:boolean',
    ],
    { indexable: true },
  )}`;

const jsonValue = (value: unknown, serializer: JSONSerializer): SQL =>
  SQL`${SQL.json.value(JSONParam.value(value, serializer))}`;

const nonScalarText = (field: DocumentField): SQL =>
  orMissing(field, field.text, SQL`${SQL.json.mayBeArray(field.textField)}`);

const nonScalarJson = (field: DocumentField): SQL =>
  orMissing(field, field.json, isContainer(field.json));

const equalityQuery = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  const exact = equalityMatches(field, value, serializer, indexes);
  if (field.hasNegativeIndex) return exact;
  if (field.hasArrayIndex) {
    const candidates =
      value !== null && typeof value !== 'object'
        ? containmentCandidates(field.path, [value, [value]], serializer)
        : undefined;
    return candidates ? SQL`(${candidates} AND ${exact})` : exact;
  }
  const valueOrNonScalar = SQL`(${field.json} = ${jsonValue(value, serializer)} OR ${isContainer(field.json)})`;
  const candidates = [
    value === null || field.traversesArrays
      ? SQL`(${field.json} IS NULL OR ${valueOrNonScalar})`
      : valueOrNonScalar,
  ];
  if (typeof value === 'string')
    candidates.push(SQL`(${field.text} = ${value} OR ${nonScalarText(field)})`);
  return SQL`(${SQL.merge([...candidates, exact], ' AND ')})`;
};

const notEqualQuery = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  if (field.hasNegativeIndex || field.hasArrayIndex)
    return SQL`(${equalityMatches(field, value, serializer)}) IS NOT TRUE`;
  if (isScalarValue(value) && !field.isNested)
    return SQL`(${scannedMembership(field, [value], serializer)}) IS NOT TRUE`;
  if (isScalarValue(value) && !field.hasArrayIndex) {
    const differs = SQL`(${SQL.json.contains(field.json, JSONParam.value(value, serializer))}) IS NOT TRUE`;
    return field.traversesArrays
      ? SQL`(CASE WHEN ${field.json} IS NULL
          THEN (${equalityMatches(field, value, serializer)}) IS NOT TRUE
          ELSE ${differs} END)`
      : differs;
  }
  return SQL`(CASE WHEN ${field.json} IS NULL OR ${isContainer(field.json)}
    THEN ${equalityMatches(field, value, serializer)}
    ELSE ${field.json} = ${jsonValue(value, serializer)} END) IS NOT TRUE`;
};

const rangeQuery = (
  field: DocumentField,
  bounds: RangeBound[],
  serializer: JSONSerializer,
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  const exact = SQL.merge(
    bounds.map(({ operator, value }) =>
      jsonPathMatch(field, OperatorMap[operator], value, serializer),
    ),
    ' AND ',
  );
  if (field.hasNegativeIndex || field.hasArrayIndex) return exact;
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
        mayUseIndex(field, indexes)
          ? nonScalarJson(field)
          : orMissing(
              field,
              field.json,
              SQL`${SQL.json.isType(field.json, 'value_type:json:array')}`,
            ),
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
      SQL`${SQL.json.isType(field.json, 'value_type:json:string')}`,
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
      SQL`${field.json} ${SQL.plain(OperatorMap[operator])} ${jsonValue(value, serializer)}`,
  );
  const hasLower = bounds.some(
    ({ operator }) => operator === '$gt' || operator === '$gte',
  );
  const hasUpper = bounds.some(
    ({ operator }) => operator === '$lt' || operator === '$lte',
  );
  const sortsBelowBooleans = SQL`${SQL.json.isType(
    field.json,
    [
      'value_type:json:null',
      'value_type:json:string',
      'value_type:json:number',
    ],
    { indexable: true },
  )}`;
  const isNumber = SQL`${SQL.json.isType(field.json, 'value_type:json:number')}`;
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
  if (values.length === 1)
    return equalityQuery(field, values[0], serializer, indexes);
  if (field.hasArrayIndex && values.every(isScalarValue)) {
    const candidates = values.map((value) =>
      containmentCandidates(field.path, [value, [value]], serializer),
    );
    const exact = exactMembership(field, values, serializer, indexes);
    return candidates.every((candidate) => candidate !== undefined)
      ? SQL`((${SQL.merge(candidates, ' OR ')}) AND ${exact})`
      : exact;
  }
  if (
    !values.every(isScalarValue) ||
    field.hasNegativeIndex ||
    field.hasArrayIndex
  )
    return SQL`(${SQL.merge(
      values.map((value) => equalityQuery(field, value, serializer, indexes)),
      ' OR ',
    )})`;
  if (!field.isNested && !mayUseIndex(field, indexes))
    return scannedMembership(field, values, serializer);
  const membership = scalarMembership(field, values, serializer);
  if (!indexes.wholeDocument || field.hasArrayIndex) return membership;
  const anyValue = values
    .map((value) => `@ == ${serializer.serialize(value)}`)
    .join(' || ');
  return SQL`(${SQL.json.matchesPath('data', `${field.jsonPath} ? (${anyValue})`)} AND ${membership})`;
};

const scalarMembership = (
  field: DocumentField,
  values: (string | number | boolean)[],
  serializer: JSONSerializer,
): SQL => {
  const exact = exactMembership(field, values, serializer);
  if (scalarTypeOf(values) === 'string')
    return scalarOrExact(
      SQL`${SQL.in(field.textField, values)} AND ${SQL.json.isType(field.json, 'value_type:json:string')}`,
      nonScalarText(field),
      exact,
    );
  return scalarOrExact(
    SQL`${SQL.in(field.jsonField, normalizedValues(values, serializer))}`,
    nonScalarJson(field),
    exact,
  );
};

const notInQuery = (
  field: DocumentField,
  values: unknown[],
  serializer: JSONSerializer,
): SQL =>
  values.length > 0 &&
  values.length <= maxExpandedMembershipValues &&
  values.every(isScalarValue) &&
  !field.isNested
    ? SQL`(${scannedMembership(field, values, serializer)}) IS NOT TRUE`
    : SQL`(${exactMembership(field, values, serializer)}) IS NOT TRUE`;

const looksLikeAnotherJSONType = (text: string): boolean =>
  /^-?\d+(\.\d+)?$/.test(text) ||
  text === 'true' ||
  text === 'false' ||
  text.startsWith('[') ||
  text.startsWith('{');

const decimalText = (number: number): string => {
  const [, sign, whole = '0', fraction = '', exponent = '0'] =
    /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(JSON.stringify(number))!;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  const text =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const trimmed = text.replace(/^0+(?=\d)/, '');
  return sign && /[1-9]/.test(trimmed) ? `-${trimmed}` : trimmed;
};

const scannedMembership = (
  field: DocumentField,
  values: (string | number | boolean)[],
  serializer: JSONSerializer,
): SQL => {
  const normalized = normalizedValues(values, serializer) as (
    string | number | boolean
  )[];
  const isPlainString = (value: string | number | boolean): value is string =>
    typeof value === 'string' && !looksLikeAnotherJSONType(value);
  const plainStrings = normalized.filter(isPlainString);
  const checkedTexts = normalized
    .filter((value) => !isPlainString(value))
    .map((value) =>
      typeof value === 'number' ? decimalText(value) : String(value),
    );
  const patterns = normalized.some((value) => typeof value === 'number')
    ? ['[%', '%.%0']
    : ['[%'];
  const candidates = SQL.merge(
    [
      ...(checkedTexts.length
        ? [SQL`${SQL.in(field.textField, checkedTexts)}`]
        : []),
      SQL`${SQL.like(field.textField, patterns)}`,
    ],
    ' OR ',
  );
  const exact = SQL.merge(
    normalized.map(
      (value) =>
        SQL`${SQL.json.contains(field.json, JSONParam.value(value, serializer))}`,
    ),
    ' OR ',
  );
  const checked = SQL`((${candidates}) AND (${exact})) IS TRUE`;
  return plainStrings.length
    ? SQL`(${SQL.in(field.textField, plainStrings)} OR ${checked})`
    : checked;
};

const largeInQuery = (
  field: DocumentField,
  values: unknown[],
  serializer: JSONSerializer,
): SQL => {
  const exact = exactMembership(field, values, serializer);
  if (field.hasNegativeIndex || field.hasArrayIndex) return exact;
  const normalized = normalizedValues(values, serializer);
  switch (scalarTypeOf(normalized)) {
    case 'string':
      return SQL`((${SQL.in(field.textField, normalized)} OR ${nonScalarText(field)}) AND ${exact})`;
    case 'number': {
      const numbers = normalized as number[];
      const minimum = numbers.reduce((min, value) => Math.min(min, value));
      const maximum = numbers.reduce((max, value) => Math.max(max, value));
      const between = SQL`${field.json} >= ${SQL.json.value(JSON.stringify(minimum))} AND ${field.json} <= ${SQL.json.value(JSON.stringify(maximum))}`;
      return SQL`(${orMissing(field, field.json, SQL`((${between}) OR ${isContainer(field.json)})`)} AND ${exact})`;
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
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  if (!values.length) return SQL`FALSE`;
  const normalized = normalizedValues(values, serializer);
  const includesStructuredValues = normalized.some(
    (value) => value !== null && typeof value === 'object',
  );
  const directFieldIsUnusable = field.hasNegativeIndex && !field.hasArrayIndex;
  const candidates = SQL.json.list(normalized, {
    alias: 'membership',
    column: 'candidates',
  });
  if (field.hasArrayIndex) {
    const scalars = normalized.filter(
      (value) => value !== null && typeof value !== 'object',
    );
    const structured = normalized.filter(
      (value) => value !== null && typeof value === 'object',
    );
    const structuredCandidates = SQL.json.list(structured, {
      alias: 'membership',
      column: 'candidates',
    });
    return SQL`(${SQL.merge(
      [
        ...(scalars.length
          ? [
              positionalMatch(
                field.path,
                membershipPredicate(scalars, serializer),
                { indexed: indexes.wholeDocument },
              ),
            ]
          : []),
        ...(structured.length
          ? [
              SQL`EXISTS (
          SELECT 1 FROM ${structuredCandidates}
          WHERE EXISTS (
            SELECT 1 FROM (${positionalValues(field.path)}) AS path_value
            WHERE ${SQL.in(SQL.json.element('path_value'), structuredCandidates)}
          )
        )`,
            ]
          : []),
        ...(normalized.includes(null)
          ? [equalityMatches(field, null, serializer)]
          : []),
      ],
      ' OR ',
    )})`;
  }
  const matches = (
    value: SQL,
    valueToken: SQLJSONField | SQLJSONElement,
  ): SQL => {
    const direct = SQL`${SQL.in(valueToken, candidates)}`;
    const elements = SQL`EXISTS (
      SELECT 1 FROM ${SQL.json.elements(arrayOrEmpty(value), { alias: 'element' })}
      WHERE ${SQL.in(SQL.json.element('element'), candidates)}
    )`;
    const scalar = includesStructuredValues
      ? direct
      : SQL`(${isScalar(value)} AND ${direct})`;
    return SQL`(${scalar} OR (${isContainer(value)} AND ${elements}))`;
  };
  const alternatives = directFieldIsUnusable
    ? []
    : [matches(field.json, field.jsonField)];
  if (field.traversesArrays) {
    const traversal = SQL`EXISTS (
      SELECT 1 FROM ${SQL.json.pathValues('data', field.jsonPath, { alias: 'nested' })}
      WHERE ${matches(SQL`${SQL.json.element('nested')}`, SQL.json.element('nested'))}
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
    SELECT 1 FROM ${candidates}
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
  const source = SQL`SELECT value FROM ${SQL.json.pathValues('data', field.jsonPath, { alias: 'path_values' })}`;
  const nested = SQL`${SQL.json.element('nested')}`;
  const available = field.hasArrayIndex
    ? positionalValues(field.path)
    : SQL`SELECT ${nested} FROM (${source}) AS nested
    UNION ALL SELECT ${SQL.json.element('element')} FROM (${source}) AS nested
      CROSS JOIN LATERAL ${SQL.json.elements(arrayOrEmpty(nested), { alias: 'element' })}`;
  const withMissing = values.includes(null)
    ? SQL`${available} UNION ALL SELECT ${SQL.json.value(SQL.literal('null'))} WHERE ${equalityMatches(field, null, serializer)}`
    : available;
  const exact = SQL`NOT EXISTS (
    SELECT value FROM ${SQL.json.elements(jsonValue(values, serializer))}
    EXCEPT (${withMissing})
  )`;
  if (
    field.hasArrayIndex ||
    field.hasNegativeIndex ||
    values.some(Array.isArray)
  )
    return SQL`(${equalityQuery(field, values[0], serializer)} AND ${exact})`;
  const candidates = SQL`${SQL.json.contains('data', documentAtPath(field.path, values, serializer))}`;
  return SQL`(${orMissing(field, field.json, candidates)} AND ${exact})`;
};

const equalityMatches = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  if (value !== null && typeof value === 'object')
    return structuredEqualityMatches(field, value, serializer);
  const equality = jsonPathMatch(field, '==', value, serializer, indexes);
  if (value !== null) return equality;
  const missingLeaf = SQL`${SQL.json.field('data', field.path)} IS NULL`;
  const missing = field.hasArrayIndex
    ? missingPathQuery(field.path)
    : !field.traversesArrays
      ? missingLeaf
      : field.hasNegativeIndex
        ? missingPathQuery(field.path)
        : SQL`(${missingLeaf} AND ${missingPathQuery(field.path)})`;
  return SQL`(${missing} OR ${equality})`;
};

const isEmbeddedDocument = (value: unknown): value is object =>
  value !== null && typeof value === 'object';

const valueOrElementEquals = (field: DocumentField, serializedValue: SQL) =>
  SQL`(${field.json} = ${serializedValue} OR EXISTS (
    SELECT 1 FROM ${SQL.json.elements(arrayOrEmpty(field.json), { alias: 'elem' })}
    WHERE ${SQL.json.element('elem')} = ${serializedValue}
  ))`;

const scannedDocumentEquality = (
  field: DocumentField,
  value: object,
  serializer: JSONSerializer,
): SQL => {
  const serializedValue = jsonValue(value, serializer);
  const candidates = SQL`${field.json} = ${serializedValue} OR ${SQL.json.contains(field.json, JSONParam.value([value], serializer))}`;
  return SQL`((${candidates}) AND ${valueOrElementEquals(field, serializedValue)}) IS TRUE`;
};

const structuredEqualityMatches = (
  field: DocumentField,
  value: object,
  serializer: JSONSerializer,
): SQL => {
  const serializedValue = jsonValue(value, serializer);
  const matches = valueOrElementEquals(field, serializedValue);
  const candidates = containmentCandidates(
    field.path,
    [value, [value]],
    serializer,
  );
  const withCandidates = (exact: SQL) =>
    candidates ? SQL`(${candidates} AND ${exact})` : exact;
  if (field.hasArrayIndex)
    return withCandidates(
      SQL`EXISTS (
        SELECT 1 FROM (${positionalValues(field.path)}) AS path_value
        WHERE ${SQL.json.element('path_value')} = ${serializedValue}
      )`,
    );
  if (!field.traversesArrays) return withCandidates(matches);
  const traversal = SQL`EXISTS (
    SELECT 1 FROM ${SQL.json.pathValues('data', field.jsonPath, { alias: 'nested' })}
    WHERE ${SQL.json.element('nested')} = ${serializedValue} OR EXISTS (
      SELECT 1 FROM ${SQL.json.elements(arrayOrEmpty(SQL`${SQL.json.element('nested')}`), { alias: 'elem' })}
      WHERE ${SQL.json.element('elem')} = ${serializedValue}
    )
  )`;
  return withCandidates(
    field.hasNegativeIndex
      ? traversal
      : SQL`(${matches} OR (${field.json} IS NULL AND ${traversal}))`,
  );
};

const missingPathQuery = (path: string): SQL => {
  const missing = new Set<string>();
  for (const segments of pathBranches(path)) {
    let scalarParent: string | undefined;
    segments.forEach((segment, index) => {
      const parent = branchPath(segments.slice(0, index));
      const key = JSON.stringify(segment.name);
      missing.add(`${parent} ? (@.type() == "object" && !exists(@.${key}))`);
      if (scalarParent) missing.add(scalarParent);
      scalarParent = `${parent} ? (@.type() == "object" && @.${key}.type() != "object" && @.${key}.type() != "array")`;
    });
    if (segments.at(-1)!.positions.length) missing.add(scalarParent!);
  }
  return SQL`(${SQL.merge(
    [...missing].map(
      (jsonPath) => SQL`${SQL.json.matchesPath('data', jsonPath)}`,
    ),
    ' OR ',
  )})`;
};

const elementFilterQuery = <T>(
  filter: PongoFilter<T>,
  serializer: JSONSerializer,
): SQL => createFilterQueryBuilder(handleDocumentOperator)(filter, serializer);

const elementMatchQuery = (
  field: DocumentField,
  value: unknown,
  serializer: JSONSerializer,
): SQL => {
  const elements = (array: SQL) =>
    SQL`${SQL.json.elements(arrayOrEmpty(array), { alias: 'element', valueColumn: 'data' })}`;
  const matching = SQL`${SQL.json.isType(SQL`data`, 'value_type:json:object')} AND ${elementFilterQuery(value as PongoFilter<PongoDocument>, serializer)}`;
  const exact = field.hasArrayIndex
    ? SQL`EXISTS (
    SELECT 1 FROM (${positionalValues(field.path, { expandsArrays: false })}) AS path_value
      CROSS JOIN LATERAL ${elements(SQL`${SQL.json.element('path_value')}`)}
    WHERE ${matching}
  )`
    : SQL`EXISTS (
    SELECT 1 FROM ${elements(field.json)}
    WHERE ${matching}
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
  return SQL`(${SQL.merge([SQL`${SQL.json.isType(field.json, 'value_type:json:array')}`, ...candidates], ' AND ')} AND ${exact})`;
};

const arrayOrEmpty = (value: SQL): SQL =>
  SQL`CASE WHEN ${SQL.json.isType(value, 'value_type:json:array')} THEN ${value} ELSE ${SQL.json.value(SQL.literal('[]'))} END`;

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
      (shape) =>
        SQL`${SQL.json.contains('data', JSONParam.value(shape, serializer))}`,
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
  indexes: DeclaredIndexes = noDeclaredIndexes,
): SQL => {
  const predicate = comparisonPredicate(comparison, value, serializer);
  return field.hasArrayIndex
    ? positionalMatch(field.path, predicate, {
        indexed: indexes.wholeDocument,
      })
    : SQL`${SQL.json.matchesPath('data', `${field.jsonPath} ? (${predicate('@')})`)}`;
};

const comparisonPredicate = (
  comparison: string,
  value: unknown,
  serializer: JSONSerializer,
): ((target: string) => string) => {
  const serializedValue = serializer.serialize(value);
  const type = value === null ? 'null' : typeof JSON.parse(serializedValue);
  return (target) =>
    `${target}.type() == "${type}" && ${target} ${comparison} ${serializedValue}`;
};

const membershipPredicate = (
  values: unknown[],
  serializer: JSONSerializer,
): ((target: string) => string) => {
  const byType = new Map<string, string[]>();
  for (const value of values) {
    const serialized = serializer.serialize(value);
    const type = value === null ? 'null' : typeof JSON.parse(serialized);
    byType.set(type, [...(byType.get(type) ?? []), serialized]);
  }
  return (target) =>
    [...byType]
      .map(
        ([type, serialized]) =>
          `(${target}.type() == "${type}" && (${serialized.map((value) => `${target} == ${value}`).join(' || ')}))`,
      )
      .join(' || ');
};

type PathSegment = Readonly<{
  name: string;
  positions: readonly number[];
  holdsObject?: boolean;
}>;

const isPosition = (part: string): boolean => /^\d+$/.test(part);

const pathBranches = (
  path: string,
  { numericFieldsInArrays }: { numericFieldsInArrays: boolean } = {
    numericFieldsInArrays: true,
  },
): PathSegment[][] =>
  path.split('.').reduce<PathSegment[][]>(
    (branches, part, index) =>
      branches.flatMap((segments) => {
        const byName = [...segments, { name: part, positions: [] }];
        if (index === 0 || !isPosition(part)) return [byName];
        const last = segments.at(-1)!;
        const parents = segments.slice(0, -1);
        return [
          numericFieldsInArrays
            ? byName
            : [
                ...parents,
                { ...last, holdsObject: true },
                { name: part, positions: [] },
              ],
          [
            ...parents,
            { ...last, positions: [...last.positions, Number(part)] },
          ],
        ];
      }),
    [[]],
  );

const accessor = (
  { name, positions }: PathSegment,
  count = positions.length,
): string =>
  `.${JSON.stringify(name)}${positions
    .slice(0, count)
    .map((position) => `[${position}]`)
    .join('')}`;

const segmentFilter = (
  segment: PathSegment,
  { onRoot, leaf }: { onRoot: boolean; leaf?: (target: string) => string },
): string =>
  [
    ...(onRoot ? [] : ['@.type() == "object"']),
    ...segment.positions.map(
      (_, count) => `@${accessor(segment, count)}.type() == "array"`,
    ),
    ...(segment.holdsObject
      ? [`@${accessor(segment)}.type() == "object"`]
      : []),
    ...(leaf ? [`(${leaf(`@${accessor(segment)}`)})`] : []),
  ].join(' && ');

const segmentPath = (segment: PathSegment, index: number): string =>
  segment.positions.length || segment.holdsObject
    ? ` ? (${segmentFilter(segment, { onRoot: index === 0 })})${accessor(segment)}`
    : accessor(segment);

const branchPath = (segments: readonly PathSegment[]): string =>
  `$${segments.map(segmentPath).join('')}`;

const expandsLeafArrays = (segments: readonly PathSegment[]): boolean =>
  segments.at(-1)!.positions.length === 0;

const positionalMatch = (
  path: string,
  predicate: (target: string) => string,
  {
    expandsArrays = true,
    indexed = false,
    fieldLeaf,
  }: { expandsArrays?: boolean; indexed?: boolean; fieldLeaf?: string } = {},
): SQL =>
  SQL`(${SQL.merge(
    pathBranches(path).map(([first, ...rest]) => {
      const scanned = !indexed && first!.positions.length > 0;
      const source = scanned
        ? documentField([first!.name, ...first!.positions].join('.')).json
        : 'data';
      const root = scanned ? '$' : `$${accessor(first!)}`;
      if (!rest.length)
        return SQL`${SQL.json.matchesPath(source, `strict ${root} ? (${predicate('@')})`)}`;
      const last = rest.at(-1)!;
      const parentsPath = `${root}${rest
        .slice(0, -1)
        .map((segment, index) => segmentPath(segment, index + 1))
        .join('')}`;
      const jsonPath =
        last.positions.length === 0 && fieldLeaf
          ? `${parentsPath}${segmentPath(last, rest.length)}${fieldLeaf}`
          : expandsArrays && last.positions.length === 0
            ? `${parentsPath}${segmentPath(last, rest.length)} ? (${predicate('@')})`
            : `${parentsPath} ? (${segmentFilter(last, { onRoot: false, leaf: predicate })})`;
      return SQL`(${SQL.merge(
        [
          ...(scanned ? [] : topLevelArrays(first!)),
          SQL`${SQL.json.matchesPath(source, jsonPath)}`,
        ],
        ' AND ',
      )})`;
    }),
    ' OR ',
  )})`;

const topLevelArrays = ({ name, positions }: PathSegment): SQL[] =>
  positions.map(
    (_, count) =>
      SQL`${SQL.json.isType(documentField([name, ...positions.slice(0, count)].join('.')).json, 'value_type:json:array')}`,
  );

const positionalValues = (
  path: string,
  { expandsArrays }: { expandsArrays: boolean } = { expandsArrays: true },
): SQL =>
  SQL.merge(
    pathBranches(path)
      .flatMap((segments) => {
        const nodes = branchPath(segments);
        return expandsArrays && expandsLeafArrays(segments)
          ? [nodes, `${nodes}[*]`]
          : [nodes];
      })
      .map(
        (jsonPath) =>
          SQL`SELECT value FROM ${SQL.json.pathValues('data', jsonPath, { alias: 'path_values' })}`,
      ),
    ' UNION ALL ',
  );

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
    SQL`SELECT ${source}._id, ${withValueAt(SQL`${source}.data`, as.split('.'), value)} AS data, ${source}._version${carried ? SQL`, ${source}._order` : SQL.EMPTY}
    FROM ${from}${orderBy ? SQL` ORDER BY ${orderBy}` : SQL.EMPTY}`;

  if (!target)
    return SQL`${withJoined(jsonArray('[]'), SQL`(${documents}) AS ${source}`)}`;

  const { tableReference } = target;

  if (looksUpThroughIndex(foreignField, target))
    return SQL`${withJoined(
      SQL`(SELECT COALESCE(jsonb_agg(${joinedDocument(foreign)}), ${jsonArray('[]')})
        FROM ${tableReference} AS ${foreign}
        WHERE ${indexedMatches(foreignField, localValues(row, localField), foreign, serializer)})`,
      SQL`(${documents}) AS ${source}`,
    )}`;

  const isPositional =
    !isMetadataPath(foreignField) && documentField(foreignField).hasArrayIndex;
  const scansOnce =
    !isMetadataPath(foreignField) &&
    !isPositional &&
    !(
      target.collection
        ? declaredIndexesOf(target.collection)
        : noDeclaredIndexes
    ).indexedPath(foreignField);

  return SQL`WITH ${documentsOf} AS (${documents}),
    ${local} AS (SELECT _id AS local_id, ${localValues(row, localField)} AS local_values FROM ${documentsOf} AS ${source}),${
      scansOnce
        ? SQL`
    ${candidates} AS (${candidateDocuments(foreignField, local, tableReference)}),
    ${arrayOrMissingCandidates} AS (SELECT * FROM ${candidates} WHERE ${arrayOrMissing(documentField(foreignField))}),`
        : SQL.EMPTY
    }
    ${pairs} AS (${
      isMetadataPath(foreignField)
        ? metadataPairs(foreignField, local, tableReference, foreign)
        : isPositional
          ? positionalPairs(
              foreignField,
              local,
              tableReference,
              foreign,
              serializer,
            )
          : documentPairs(
              foreignField,
              local,
              scansOnce
                ? {
                    keyed: candidates,
                    arrayOrMissing: arrayOrMissingCandidates,
                  }
                : {
                    keyed: SQL`${tableReference}`,
                    arrayOrMissing: SQL`${tableReference}`,
                  },
              foreign,
              serializer,
            )
    })
    ${withJoined(
      SQL`COALESCE(${joined}.documents, ${jsonArray('[]')})`,
      SQL`${documentsOf} AS ${source} LEFT JOIN (
        SELECT ${pairs}.local_id, jsonb_agg(DISTINCT ${pairs}.document) AS documents
        FROM ${pairs}
        GROUP BY ${pairs}.local_id
      ) AS ${joined} ON ${joined}.local_id = ${source}._id`,
    )}`;
};

const looksUpThroughIndex = (
  path: string,
  { collection }: PongoLookupTarget,
): boolean =>
  path === '_id' ||
  (!isMetadataPath(path) &&
    !documentField(path).hasArrayIndex &&
    collection !== undefined &&
    jsonPathIndexOf(collection, 'data', path) !== undefined);

const localKeys = (values: SQL, condition: SQL): SQL => {
  const localKey = SQL.json.element('local_key');
  return SQL`ARRAY(SELECT ${SQL.json.field(SQL`${localKey}`, [])} FROM ${SQL.json.elements(values, { alias: 'local_key' })} WHERE ${condition})`;
};

const indexedMatches = (
  path: string,
  values: SQL,
  foreign: SQL,
  serializer: JSONSerializer,
): SQL => {
  const localKey = SQL.json.element('local_key');
  if (path === '_id')
    return SQL`${foreign}._id = ANY(${localKeys(values, SQL`${SQL.json.isType(localKey, 'value_type:json:string')}`)})`;
  const field = documentField(path);
  return SQL`(${field.text} = ANY(${localKeys(values, SQL`NOT ${SQL.json.isType(localKey, 'value_type:json:null')}`)})
    OR ${SQL.json.mayBeArray(field.textField)}
    OR (${field.text} IS NULL AND ${mayBeMissing(field, values)}))
    AND ${exactMatches(values, field, serializer)}`;
};

const mayBeMissing = (field: DocumentField, values: SQL): SQL =>
  field.traversesArrays
    ? SQL`TRUE`
    : SQL`${SQL.json.contains(values, '[null]')}`;

const withValueAt = (
  document: SQL,
  [key, ...rest]: string[],
  value: SQL,
): SQL => {
  const child = SQL.json.field(document, [key!], {
    type: SQL.column.type.JSONB(),
  });
  return SQL`${SQL.json.set(
    document,
    [key!],
    rest.length
      ? withValueAt(
          SQL`(CASE WHEN ${SQL.json.isType(child, 'value_type:json:object')} THEN ${child} ELSE ${jsonArray('{}')} END)`,
          rest,
          value,
        )
      : value,
  )}`;
};

const localValues = (alias: string, path: string): SQL => {
  if (path === '_version')
    return SQL`jsonb_build_array(${SQL.plain(alias)}._version)`;
  const jsonPaths = documentField(path).hasArrayIndex
    ? pathBranches(path, { numericFieldsInArrays: false }).map(branchPath)
    : [SQL.json.path(path)];
  const values = SQL.merge(
    jsonPaths.map(
      (jsonPath) =>
        SQL`jsonb_path_query_array(${SQL.plain(alias)}.data, ${`${jsonPath}[*]`}::jsonpath)`,
    ),
    ' || ',
  );
  return SQL`COALESCE(NULLIF(${values}, ${jsonArray('[]')}), ${jsonArray('[null]')})`;
};

const joinedDocument = (foreign: SQL): SQL =>
  SQL`${SQL.json.merge(
    SQL`${foreign}.data`,
    SQL`jsonb_build_object('_id', ${foreign}._id, '_version', ${foreign}._version)`,
  )}`;

const metadataPairs = (
  path: '_id' | '_version',
  local: SQL,
  target: SQLTableReference,
  foreign: SQL,
): SQL => {
  const localKey = SQL.json.element('local_key');
  const matches =
    path === '_id'
      ? SQL`${SQL.json.isType(localKey, 'value_type:json:string')} AND ${foreign}._id = ${SQL.json.field(SQL`${localKey}`, [])}`
      : SQL`${foreign}._version = CASE WHEN ${SQL.json.isType(localKey, 'value_type:json:number')} THEN ${SQL.json.field(SQL`${localKey}`, [], { type: SQL.column.type.Numeric })} END`;
  return SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${local} CROSS JOIN ${SQL.json.elements(SQL`${local}.local_values`, { alias: 'local_key' })}
    JOIN ${target} AS ${foreign} ON ${matches}`;
};

const positionalPairs = (
  path: string,
  local: SQL,
  target: SQLTableReference,
  foreign: SQL,
  serializer: JSONSerializer,
): SQL => {
  const localKey = SQL.json.element('local_key');
  return SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${target} AS ${foreign}
    CROSS JOIN LATERAL (${positionalValues(path)}) AS path_value
    JOIN (${local} CROSS JOIN ${SQL.json.elements(SQL`${local}.local_values`, { alias: 'local_key' })})
      ON ${SQL.json.element('path_value')} = ${localKey}
    UNION ALL
    SELECT ${local}.local_id, ${joinedDocument(foreign)}
    FROM ${target} AS ${foreign} JOIN ${local}
      ON ${SQL.json.contains(SQL`${local}.local_values`, '[null]')}
    WHERE ${equalityMatches(documentField(path), null, serializer)}`;
};

const candidateDocuments = (
  path: string,
  local: SQL,
  target: SQLTableReference,
): SQL => {
  const localKey = SQL.json.element('local_key');
  const key = documentField(path).text;
  return SQL`SELECT _id, data, _version
    FROM ${target}
    WHERE (
      SELECT jsonb_object_agg(${SQL.json.field(SQL`${localKey}`, [])}, TRUE)
      FROM ${local} CROSS JOIN ${SQL.json.elements(SQL`${local}.local_values`, { alias: 'local_key' })}
      WHERE NOT ${SQL.json.isType(localKey, 'value_type:json:null')}) ? (${key})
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
  const localKey = SQL.json.element('local_key');
  const field = documentField(path);
  const values = SQL`${local}.local_values`;
  const exact = exactMatches(values, field, serializer);
  return SQL`SELECT ${local}.local_id, ${joinedDocument(foreign)} AS document
    FROM ${local} CROSS JOIN ${SQL.json.elements(values, { alias: 'local_key' })}
    JOIN ${target.keyed} AS ${foreign} ON ${field.text} = ${SQL.json.field(SQL`${localKey}`, [])}
    WHERE NOT ${SQL.json.isType(localKey, 'value_type:json:null')} AND ${field.json} = ${localKey}
    UNION ALL
    SELECT ${local}.local_id, ${joinedDocument(foreign)}
    FROM ${target.arrayOrMissing} AS ${foreign} JOIN ${local}
      ON ${arrayOrMissing(field)}
      AND (${SQL.json.mayBeArray(field.textField)} OR ${mayBeMissing(field, values)})
    WHERE ${exact}`;
};

const scalarItem = '@.type() != "array" && @.type() != "object"';

const exactMatches = (
  values: SQL,
  field: DocumentField,
  serializer: JSONSerializer,
): SQL => {
  const foreignValue = SQL.json.element('foreign_value');
  const localKey = SQL.json.element('local_key');
  const structured: JSONValueTypeName[] = [
    'value_type:json:object',
    'value_type:json:array',
  ];
  return SQL`(jsonb_path_exists(data, ${`${field.jsonPath} ? (${scalarItem} && @ == $keys[*])`}::jsonpath, jsonb_build_object('keys', jsonb_path_query_array(${values}, ${`$ ? (${scalarItem})`}::jsonpath)))
    OR (${SQL.json.contains(values, '[null]')} AND ${equalityMatches(field, null, serializer)})
    OR (${SQL.json.matchesPath(values, '$ ? (@.type() == "object" || @.type() == "array")')} AND EXISTS (
      SELECT 1 FROM ${SQL.json.elements(SQL`jsonb_path_query_array(data, ${field.jsonPath}::jsonpath) || jsonb_path_query_array(data, ${`${field.jsonPath}[*]`}::jsonpath)`, { alias: 'foreign_value' })}
      WHERE ${SQL.json.isType(foreignValue, structured)} AND EXISTS (
        SELECT 1 FROM ${SQL.json.elements(values, { alias: 'local_key' })}
        WHERE ${localKey} = ${foreignValue}))))`;
};
