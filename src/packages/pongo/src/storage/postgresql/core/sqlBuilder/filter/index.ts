import type { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import { createFilterQueryBuilder } from '../../../../../core/collection/filters/filterQuery';
import type { PongoFilter } from '../../../../../core';
import {
  handleOperator,
  handleOperators,
  noDeclaredIndexes,
  type DeclaredIndexes,
} from './queryOperators';

export * from './queryOperators';

export const filterQueryBuilder = (indexes: DeclaredIndexes) =>
  createFilterQueryBuilder(
    (path, operator, value, serializer) =>
      handleOperator(path, operator, value, serializer, indexes),
    (path, operators, serializer) =>
      handleOperators(path, operators, serializer, indexes),
  );

export const constructFilterQuery = <T>(
  filter: PongoFilter<T>,
  serializer: JSONSerializer,
): SQL => filterQueryBuilder(noDeclaredIndexes)(filter, serializer);
