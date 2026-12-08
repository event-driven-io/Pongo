import { createFilterQueryBuilder } from '../../../../filterQuery';
import { handleOperator } from './queryOperators';

export * from './queryOperators';

export const constructFilterQuery = createFilterQueryBuilder(handleOperator);
