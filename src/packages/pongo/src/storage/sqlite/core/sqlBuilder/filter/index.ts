import type { JSONSerializer, SQL } from '@event-driven-io/dumbo';
import type { PongoFilter } from '../../../../../core';
import { createFilterQueryBuilder } from '../../../../../core/collection/filters/filterQuery';
import { handleOperator } from './queryOperators';

export * from './queryOperators';

export const constructFilterQuery = <T>(
  filter: PongoFilter<T>,
  serializer: JSONSerializer,
): SQL => createFilterQueryBuilder(handleOperator)(filter, serializer);
