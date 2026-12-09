import { SQL } from '../../../../core';

const pathParts = (path: string | readonly string[]): string[] =>
  typeof path === 'string' ? path.split('.') : [...path];

const canUseUnquotedArrayElement = (value: string): boolean =>
  /^[A-Za-z0-9_$]+$/.test(value);

const arrayElement = (value: string): string =>
  canUseUnquotedArrayElement(value)
    ? value
    : `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const pathArrayLiteral = (values: string[]): string => {
  const arrayValue = `{${values.map(arrayElement).join(',')}}`;
  return SQL.literal(arrayValue).value;
};

const path = (path: string | readonly string[]) =>
  SQL.plain(pathArrayLiteral(pathParts(path)));

const fieldOperator = (path: string | readonly string[]): string => {
  const parts = pathParts(path);

  return parts.length === 1
    ? `-> ${SQL.literal(parts[0]!).value}`
    : `#> ${pathArrayLiteral(parts)}`;
};

const field = (source: SQL, path: string | readonly string[]): SQL =>
  SQL`${source} ${SQL.plain(fieldOperator(path))}`;

const textField = (source: SQL, path: string): SQL => {
  const parts = pathParts(path);

  return parts.length === 1
    ? SQL`${source} ->> ${SQL.literal(parts[0]!)}`
    : SQL`${source} #>> ${PostgreSQLJSON.path(path)}`;
};

const jsonPath = (path: string | readonly string[]): string =>
  '$' +
  pathParts(path)
    .map((part) => `.${JSON.stringify(part)}`)
    .join('');

export const PostgreSQLJSON = {
  field,
  jsonPath,
  fieldOperator,
  path,
  textField,
} as const;
