import {
  BIGINT,
  BOOLEAN,
  DOUBLE,
  DuckDBListType,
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

const isNumeric = (item: unknown): item is number | bigint =>
  typeof item === 'number' || typeof item === 'bigint';

const numericType = (items: (number | bigint)[]): DuckDBType => {
  const numbers = items.filter((item) => typeof item === 'number');
  if (!numbers.every(Number.isSafeInteger)) return DOUBLE;
  if (numbers.length < items.length) return HUGEINT;
  return numbers.every((number) => Math.abs(number) <= maxInteger)
    ? INTEGER
    : BIGINT;
};

const itemType = (items: readonly unknown[]): DuckDBType => {
  const present = items.filter((item) => item !== null);

  if (present.length === 0) return SQLNULL;
  if (present.every(isNumeric)) return numericType(present);
  if (present.every((item) => typeof item === 'boolean')) return BOOLEAN;
  if (present.every((item) => Array.isArray(item)))
    return LIST(itemType(present.flat()));
  return VARCHAR;
};

const toItem = (item: unknown, type: DuckDBType): DuckDBValue => {
  if (Array.isArray(item) && type instanceof DuckDBListType)
    return toList(item, type);
  if (type === HUGEINT && typeof item === 'number') return BigInt(item);
  if (type === DOUBLE && typeof item === 'bigint') return Number(item);
  return item as DuckDBValue;
};

const toList = (items: unknown[], { valueType }: DuckDBListType): DuckDBValue =>
  listValue(items.map((item) => toItem(item, valueType)));

export const bindParameters = (
  params: unknown[],
): { values: DuckDBValue[]; types: DuckDBType[] } => {
  const types: DuckDBType[] = [];
  const values = params.map((param, index) => {
    if (!Array.isArray(param)) return param as DuckDBValue;
    const type = LIST(itemType(param));
    types[index] = type;
    return toList(param, type);
  });

  return { values, types };
};
