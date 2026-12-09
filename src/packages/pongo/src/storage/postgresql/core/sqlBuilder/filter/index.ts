import { createFilterQueryBuilder } from '../../../../filterQuery';
import { handleOperator, handleOperators } from './queryOperators';

export * from './queryOperators';

export const constructFilterQuery = createFilterQueryBuilder(
  handleOperator,
  handleOperators,
);
