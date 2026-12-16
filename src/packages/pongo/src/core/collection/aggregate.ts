import {
  mapColumnToBigint,
  mapSQLQueryResult,
  SQL,
  type SQLTableReference,
} from '@event-driven-io/dumbo';
import { NotImplementedError, PongoError } from '../errors';
import type {
  FindOptions,
  PongoAggregationStage,
  PongoDocument,
  PongoFilter,
  PongoLookup,
  PongoSort,
} from '../typing';
import type {
  PongoLookupTarget,
  PongoLookupTargets,
} from './pongoCollectionSchema';
import { hasOperators } from './query';

export type AggregationDialect = {
  where: (filter: PongoFilter<PongoDocument>) => SQL;
  orderBy: (sort: PongoSort) => SQL;
  paging: (paging: Pick<FindOptions, 'limit' | 'skip'>) => SQL;
  separateSubquery: SQL;
  lookup: (
    documents: SQL,
    alias: string,
    lookup: PongoLookup,
    target: PongoLookupTarget | undefined,
    order: LookupOrder,
  ) => SQL;
};

export type LookupOrder = { orderBy: SQL | undefined; carried: boolean };

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const bsonTypeName = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'number'
        ? Number.isInteger(value)
          ? 'int'
          : 'double'
        : typeof value === 'boolean'
          ? 'bool'
          : typeof value;

export const nonNegativeInteger = (
  name: string,
  value: unknown,
  argument: string = name,
): number => {
  if (typeof value !== 'number')
    throw new PongoError(
      `invalid argument to ${argument}: Expected a number in: ${name}: ${JSON.stringify(value)}`,
    );
  if (!Number.isInteger(value))
    throw new PongoError(
      `invalid argument to ${argument}: Expected an integer: ${name}: ${value}`,
    );
  if (value < 0)
    throw new PongoError(
      `invalid argument to ${argument}: Expected a non-negative number in: ${name}: ${value}`,
    );
  return value;
};

const validated = (name: string, argument: unknown): void => {
  switch (name) {
    case '$match':
      if (!isObject(argument))
        throw new PongoError(
          'the match filter must be an expression in an object',
        );
      return;
    case '$sort':
      if (!isObject(argument))
        throw new PongoError('the $sort key specification must be an object');
      if (Object.keys(argument).length === 0)
        throw new PongoError('$sort stage must have at least one sort key');
      if (
        Object.values(argument).some(
          (direction) => direction !== 1 && direction !== -1,
        )
      )
        throw new PongoError(
          '$sort key ordering must be 1 (for ascending) or -1 (for descending)',
        );
      return;
    case '$skip':
      nonNegativeInteger(name, argument, `${name} stage`);
      return;
    case '$limit':
      if (nonNegativeInteger(name, argument, `${name} stage`) === 0)
        throw new PongoError('the limit must be positive');
      return;
    case '$lookup': {
      if (!isObject(argument))
        throw new PongoError(
          `the $lookup stage specification must be an object, but found ${bsonTypeName(argument)}`,
        );
      if ('pipeline' in argument || 'let' in argument)
        throw new NotImplementedError(
          'Unsupported aggregation stage: $lookup with pipeline or let',
        );
      if (argument.from === undefined)
        throw new PongoError("must specify 'pipeline' when 'from' is empty");
      if (typeof argument.from !== 'string')
        throw new PongoError(
          `$lookup 'from' field must be a string, but found ${bsonTypeName(argument.from)}`,
        );
      if (argument.as === undefined)
        throw new PongoError(
          "BSON field '$lookup.as' is missing but a required field",
        );
      for (const field of ['as', 'localField', 'foreignField'])
        if (
          argument[field] !== undefined &&
          typeof argument[field] !== 'string'
        )
          throw new PongoError(
            `BSON field '$lookup.${field}' is the wrong type '${bsonTypeName(argument[field])}', expected type 'string'`,
          );
      if (
        argument.localField === undefined ||
        argument.foreignField === undefined
      )
        throw new PongoError(
          "$lookup requires both or neither of 'localField' and 'foreignField' to be specified",
        );
      return;
    }
    default:
      throw new NotImplementedError(`Unsupported aggregation stage: ${name}`);
  }
};

export const aggregationStages = (
  pipeline: readonly unknown[],
): PongoAggregationStage[] =>
  pipeline.map((stage) => {
    const names = isObject(stage) ? Object.keys(stage) : [];
    if (names.length !== 1)
      throw new PongoError(
        'A pipeline stage specification object must contain exactly one field.',
      );
    const name = names[0]!;
    validated(name, (stage as Record<string, unknown>)[name]);
    return stage as PongoAggregationStage;
  });

export const lookupsOf = (stages: PongoAggregationStage[]): PongoLookup[] =>
  stages.flatMap((stage) => ('$lookup' in stage ? [stage.$lookup] : []));

type Level = {
  source: SQL;
  where: PongoFilter<PongoDocument>[];
  lookup: PongoLookup | undefined;
  order: PongoSort | 'carried' | undefined;
  skip: number | undefined;
  limit: number | undefined;
};

const levelOf = (source: SQL, order: Level['order'] = undefined): Level => ({
  source,
  where: [],
  lookup: undefined,
  order,
  skip: undefined,
  limit: undefined,
});

const overlaps = (left: string, right: string) =>
  left === right ||
  left.startsWith(`${right}.`) ||
  right.startsWith(`${left}.`);

const filterPaths = (filter: PongoFilter<PongoDocument>): string[] =>
  Object.entries(filter).flatMap(([key, value]) =>
    !key.startsWith('$')
      ? [key]
      : Array.isArray(value)
        ? (value as PongoFilter<PongoDocument>[]).flatMap(filterPaths)
        : [],
  );

const versionNumber = (value: unknown): unknown =>
  typeof value === 'bigint' ||
  (typeof value === 'string' && /^-?\d+$/.test(value))
    ? Number(value)
    : value;

const versionCondition = (condition: unknown): unknown =>
  isObject(condition)
    ? Object.fromEntries(
        Object.entries(condition).map(([operator, value]) => [
          operator,
          Array.isArray(value)
            ? value.map(versionNumber)
            : versionNumber(value),
        ]),
      )
    : versionNumber(condition);

const joinedVersionsAsNumbers = (
  filter: PongoFilter<PongoDocument>,
  versionPaths: string[],
  prefix = '',
): PongoFilter<PongoDocument> =>
  Object.fromEntries(
    Object.entries(filter).map(([key, value]) => {
      if (key === '$and' || key === '$or' || key === '$nor')
        return [
          key,
          (value as PongoFilter<PongoDocument>[]).map((nested) =>
            joinedVersionsAsNumbers(nested, versionPaths, prefix),
          ),
        ];
      const path = `${prefix}${key}`;
      if (versionPaths.includes(path)) return [key, versionCondition(value)];
      if (
        !isObject(value) ||
        !versionPaths.some((versionPath) => versionPath.startsWith(`${path}.`))
      )
        return [key, value];
      if (!hasOperators(value))
        return [key, joinedVersionsAsNumbers(value, versionPaths, `${path}.`)];
      return [
        key,
        isObject(value.$elemMatch)
          ? {
              ...value,
              $elemMatch: joinedVersionsAsNumbers(
                value.$elemMatch,
                versionPaths,
                `${path}.`,
              ),
            }
          : value,
      ];
    }),
  );

export const aggregateSQL = (
  tableReference: SQLTableReference,
  stages: PongoAggregationStage[],
  targets: PongoLookupTargets,
  dialect: AggregationDialect,
): SQL => {
  const render = (
    level: Level,
    alias: string,
    { carryOrder, separate }: { carryOrder: boolean; separate: boolean },
  ): SQL => {
    const orderBy =
      level.order === 'carried'
        ? SQL`_order`
        : level.order
          ? dialect.orderBy(level.order)
          : undefined;
    const numbered = orderBy !== undefined && carryOrder;
    const order = numbered
      ? SQL`, ROW_NUMBER() OVER (ORDER BY ${orderBy}) AS _order`
      : level.order === 'carried' && level.lookup
        ? SQL`, _order`
        : SQL.EMPTY;
    const documents = SQL.merge(
      [
        SQL`SELECT _id, data, _version${order} FROM ${level.source} AS ${SQL.plain(alias)}`,
        dialect.where({ $and: level.where }),
        orderBy ? SQL`ORDER BY ${orderBy}` : SQL.EMPTY,
        dialect.paging({
          ...(level.limit !== undefined ? { limit: level.limit } : {}),
          ...(level.skip !== undefined ? { skip: level.skip } : {}),
        }),
      ],
      ' ',
    );

    return SQL.merge(
      [
        level.lookup
          ? dialect.lookup(
              documents,
              alias,
              level.lookup,
              targets.get(level.lookup.from),
              { orderBy, carried: numbered },
            )
          : documents,
        separate ? dialect.separateSubquery : SQL.EMPTY,
      ],
      ' ',
    );
  };

  const levels: Level[] = [levelOf(SQL`${tableReference}`)];
  const current = () => levels[levels.length - 1]!;
  const wrap = () => {
    const inner = current();
    const alias = `stage_${levels.length - 1}`;
    levels.push(
      levelOf(
        SQL`(${render(inner, alias, {
          carryOrder: inner.order !== undefined,
          separate:
            inner.lookup !== undefined &&
            inner.limit === undefined &&
            inner.skip === undefined,
        })})`,
        inner.order !== undefined ? 'carried' : undefined,
      ),
    );
    return current();
  };

  const versionPaths: string[] = [];

  for (const stage of stages) {
    if ('$match' in stage) {
      const { lookup } = current();
      const level =
        current().skip !== undefined ||
        current().limit !== undefined ||
        (lookup &&
          filterPaths(stage.$match).some((path) => overlaps(path, lookup.as)))
          ? wrap()
          : current();
      level.where.push(joinedVersionsAsNumbers(stage.$match, versionPaths));
    } else if ('$lookup' in stage) {
      const level = current().lookup ? wrap() : current();
      level.lookup = stage.$lookup;
      versionPaths.push(`${stage.$lookup.as}._version`);
    } else if ('$sort' in stage) {
      const { lookup } = current();
      const level =
        current().skip !== undefined ||
        current().limit !== undefined ||
        (lookup &&
          Object.keys(stage.$sort).some((field) => overlaps(field, lookup.as)))
          ? wrap()
          : current();
      level.order = stage.$sort;
    } else if ('$skip' in stage) {
      const level = current().limit !== undefined ? wrap() : current();
      level.skip = (level.skip ?? 0) + stage.$skip;
    } else {
      const level = current();
      level.limit = Math.min(level.limit ?? stage.$limit, stage.$limit);
    }
  }

  return SQL`${render(current(), `stage_${levels.length - 1}`, {
    carryOrder: false,
    separate: false,
  })};`;
};

const valueAt = (document: PongoDocument, path: readonly string[]): unknown =>
  path.reduce<unknown>(
    (value, key) => (isObject(value) ? value[key] : undefined),
    document,
  );

const withValueAt = (
  document: PongoDocument,
  [key, ...rest]: readonly string[],
  value: unknown,
): PongoDocument => ({
  ...document,
  [key!]: rest.length
    ? withValueAt(document[key!] as PongoDocument, rest, value)
    : value,
});

const withVersion = (joined: unknown): unknown =>
  mapSQLQueryResult(joined, mapColumnToBigint('_version'));

export const withJoinedVersions = <Document extends PongoDocument>(
  document: Document,
  stages: PongoAggregationStage[],
): Document =>
  lookupsOf(stages).reduce<PongoDocument>((result, { as }) => {
    const path = SQL.json.pathParts(as);
    const joined = valueAt(result, path);
    return Array.isArray(joined)
      ? withValueAt(result, path, joined.map(withVersion))
      : result;
  }, document) as Document;
