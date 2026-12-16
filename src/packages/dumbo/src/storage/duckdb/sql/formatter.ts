import { registerFormatter, SQLFormatter } from '../../../core';

const duckdbFormatter: SQLFormatter = SQLFormatter({
  valueMapper: {
    mapPlaceholder: (index: number): string => `$${index + 1}`,
    mapBigInt: (value: bigint): bigint => value,
  },
});

registerFormatter('DuckDB', duckdbFormatter);

export { duckdbFormatter };
