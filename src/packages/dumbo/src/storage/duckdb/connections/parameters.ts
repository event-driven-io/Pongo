import {
  BIGINT,
  BOOLEAN,
  DOUBLE,
  HUGEINT,
  INTEGER,
  LIST,
  listValue,
  SQLNULL,
  VARCHAR,
  type DuckDBType,
  type DuckDBValue,
} from '@duckdb/node-api';

const maxInteger = 2_147_483_647;

const numberType = (numbers: number[]): DuckDBType => {
  if (!numbers.every(Number.isSafeInteger)) return DOUBLE;
  return numbers.every((number) => Math.abs(number) <= maxInteger)
    ? INTEGER
    : BIGINT;
};

const itemType = (items: readonly unknown[]): DuckDBType => {
  const present = items.filter((item) => item !== null);

  if (present.length === 0) return SQLNULL;
  if (present.every((item) => typeof item === 'number'))
    return numberType(present);
  if (present.every((item) => typeof item === 'bigint')) return HUGEINT;
  if (present.every((item) => typeof item === 'boolean')) return BOOLEAN;
  if (present.every((item) => Array.isArray(item)))
    return LIST(itemType(present.flat()));
  return VARCHAR;
};

const toDuckDBValue = (param: unknown): DuckDBValue =>
  Array.isArray(param)
    ? listValue(param.map(toDuckDBValue))
    : (param as DuckDBValue);

export const bindParameters = (
  params: unknown[],
): { values: DuckDBValue[]; types: DuckDBType[] } => {
  const types: DuckDBType[] = [];
  params.forEach((param, index) => {
    if (Array.isArray(param)) types[index] = LIST(itemType(param));
  });

  return { values: params.map(toDuckDBValue), types };
};
