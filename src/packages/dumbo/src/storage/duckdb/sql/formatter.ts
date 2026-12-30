import {
  defaultProcessorsRegistry,
  registerFormatter,
  SQLFormatter,
  SQLProcessorsRegistry,
} from '../../../core';
import { DuckDBArrayProcessor, DuckDBInProcessor } from './processors';

let duckdbProcessors: SQLProcessorsRegistry | undefined;

const duckdbProcessorsRegistry = (): SQLProcessorsRegistry =>
  (duckdbProcessors ??= SQLProcessorsRegistry({
    from: defaultProcessorsRegistry,
  }).register(DuckDBArrayProcessor, DuckDBInProcessor));

const duckdbFormatter: SQLFormatter = SQLFormatter({
  processorsRegistry: {
    get: (tokenType) => duckdbProcessorsRegistry().get(tokenType),
    all: () => duckdbProcessorsRegistry().all(),
  },
  valueMapper: {
    mapPlaceholder: (index: number): string => `$${index + 1}`,
    mapBigInt: (value: bigint): bigint => value,
  },
});

registerFormatter('DuckDB', duckdbFormatter);

export { duckdbFormatter };
