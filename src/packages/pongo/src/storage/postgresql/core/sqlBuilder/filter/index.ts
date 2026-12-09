import { createFilterQueryBuilder } from '../../../../filterQuery';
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

export const constructFilterQuery = filterQueryBuilder(noDeclaredIndexes);
