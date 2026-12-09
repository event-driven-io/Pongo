import type { JSONSerializer } from '@event-driven-io/dumbo';
import { SQL } from '@event-driven-io/dumbo';
import {
  hasOperators,
  NotImplementedError,
  objectEntries,
  QueryOperators,
  type PongoFilter,
} from '../../index';

export const maxExpandedAllValues = 8;

type FilterOperatorBuilder = (
  path: string,
  operator: string,
  value: unknown,
  serializer: JSONSerializer,
) => SQL;

type FilterOperatorsBuilder = (
  path: string,
  operators: [string, unknown][],
  serializer: JSONSerializer,
) => SQL;

export const createFilterQueryBuilder = (
  handleOperator: FilterOperatorBuilder,
  handleOperators: FilterOperatorsBuilder = (path, operators, serializer) =>
    SQL.merge(
      operators.map(([operator, value]) =>
        handleOperator(path, operator, value, serializer),
      ),
      ' AND ',
    ),
) => {
  const AND = 'AND';
  const OR = 'OR';

  const unsupportedRootOperators = ['$text', '$where', '$comment'] as const;

  const constructFilterQuery = <T>(
    filter: PongoFilter<T>,
    serializer: JSONSerializer,
  ): SQL => {
    ensureSupportedRootOperators(filter);
    const parts: SQL[] = [];

    const fieldFilterQuery = constructFieldFilterQuery(filter, serializer);
    if (!SQL.check.isEmpty(fieldFilterQuery)) {
      parts.push(fieldFilterQuery);
    }

    const orFilterQuery = constructLogicalFilterQuery(
      filter.$or,
      OR,
      serializer,
    );
    if (!SQL.check.isEmpty(orFilterQuery)) {
      parts.push(orFilterQuery);
    }

    const andFilterQuery = constructLogicalFilterQuery(
      filter.$and,
      AND,
      serializer,
    );
    if (!SQL.check.isEmpty(andFilterQuery)) {
      parts.push(andFilterQuery);
    }

    const norFilterQuery = constructNorFilterQuery(filter.$nor, serializer);
    if (!SQL.check.isEmpty(norFilterQuery)) {
      parts.push(norFilterQuery);
    }

    return SQL.merge(parts, ` ${AND} `);
  };

  const constructFieldFilterQuery = <T>(
    filter: PongoFilter<T>,
    serializer: JSONSerializer,
  ): SQL =>
    SQL.merge(
      objectEntries(filter).flatMap(([key, value]) =>
        isLogicalRootOperator(key)
          ? []
          : [
              isRecord(value)
                ? constructComplexFilterQuery(key, value, serializer)
                : handleOperator(key, QueryOperators.$eq, value, serializer),
            ],
      ),
      ` ${AND} `,
    );

  const constructLogicalFilterQuery = <T>(
    filters: PongoFilter<T>[] | undefined,
    joinOperator: typeof AND | typeof OR,
    serializer: JSONSerializer,
  ): SQL => {
    if (!filters?.length) {
      return SQL.EMPTY;
    }

    const subFilterQueries = filters.reduce<SQL[]>((queries, filter) => {
      const query = constructFilterQuery(filter, serializer);
      if (!SQL.check.isEmpty(query)) {
        queries.push(query);
      }

      return queries;
    }, []);

    if (subFilterQueries.length === 0) {
      return SQL.EMPTY;
    }

    if (subFilterQueries.length === 1) {
      return wrapFilterQuery(subFilterQueries[0]!);
    }

    return SQL`(${SQL.merge(subFilterQueries.map(wrapFilterQuery), ` ${joinOperator} `)})`;
  };

  const constructNorFilterQuery = <T>(
    filters: PongoFilter<T>[] | undefined,
    serializer: JSONSerializer,
  ): SQL => {
    if (!filters?.length) {
      return SQL.EMPTY;
    }

    const logicalFilterQuery = constructLogicalFilterQuery(
      filters,
      OR,
      serializer,
    );
    return SQL.check.isEmpty(logicalFilterQuery)
      ? SQL.EMPTY
      : SQL`(${logicalFilterQuery}) IS NOT TRUE`;
  };

  const constructComplexFilterQuery = (
    key: string,
    value: Record<string, unknown>,
    serializer: JSONSerializer,
  ): SQL => {
    if (hasOperators(value))
      return handleOperators(key, objectEntries(value), serializer);

    return SQL.merge(
      objectEntries(value).map(([nestedKey, val]) =>
        handleOperator(
          `${key}.${nestedKey}`,
          QueryOperators.$eq,
          val,
          serializer,
        ),
      ),
      ` ${AND} `,
    );
  };

  const wrapFilterQuery = (filterQuery: SQL): SQL => SQL`(${filterQuery})`;

  const ensureSupportedRootOperators = (filter: object): void => {
    for (const operator of unsupportedRootOperators) {
      if (operator in filter) {
        throw new NotImplementedError(`Unsupported root operator: ${operator}`);
      }
    }
  };

  const isLogicalRootOperator = (key: string): key is '$and' | '$nor' | '$or' =>
    key === '$and' || key === '$nor' || key === '$or';

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date);

  return constructFilterQuery;
};
