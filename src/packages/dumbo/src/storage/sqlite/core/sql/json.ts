import { SQL, type SQLProcessorContext } from '../../../../core';

const pathSegment = (segment: string): string =>
  /^[A-Za-z_][A-Za-z0-9_$]*$/.test(segment)
    ? segment
    : `"${segment.replace(/"/g, '""')}"`;

const path = (path: string | readonly string[]) =>
  SQL.literal(
    typeof path === 'string'
      ? `$.${SQL.json.pathParts(path).join('.')}`
      : `$.${SQL.json.pathParts(path).map(pathSegment).join('.')}`,
  );

const isPosition = (segment: string): boolean => /^[0-9]+$/.test(segment);

const keys = (segments: readonly string[]): string =>
  segments.map((segment) => `.${pathSegment(segment)}`).join('');

const literal = (value: string): string => SQL.literal(value).value;

const writePaths = (path: readonly string[]): string[] =>
  SQL.json
    .pathParts(path)
    .reduce<string[]>(
      (prefixes, segment) =>
        isPosition(segment)
          ? [
              ...prefixes.map((prefix) => `${prefix}${keys([segment])}`),
              ...prefixes.map((prefix) => `${prefix}[${segment}]`),
            ]
          : prefixes.map((prefix) => `${prefix}${keys([segment])}`),
      ['$'],
    )
    .map(literal);

const addReadPath = (
  path: readonly string[],
  addDocument: () => void,
  context: SQLProcessorContext,
): void => {
  const { builder } = context;
  const last = SQL.json.pathParts(path).findLastIndex(isPosition);
  if (last === -1) {
    builder.addSQL(literal(`$${keys(path)}`));
    return;
  }
  const prefix = path.slice(0, last);
  const position = path[last]!;
  const rest = path.slice(last + 1);
  const asPosition = `[${position}]${keys(rest)}`;
  const asKey = keys([position, ...rest]);

  builder.addSQL('CASE WHEN json_type(');
  addDocument();
  builder.addSQL(', ');

  if (!prefix.some(isPosition)) {
    const parent = `$${keys(prefix)}`;
    builder.addSQL(
      `${literal(parent)}) = 'array' THEN ${literal(parent + asPosition)} ELSE ${literal(parent + asKey)} END`,
    );
    return;
  }

  addReadPath(prefix, addDocument, context);
  builder.addSQL(") = 'array' THEN ");
  addReadPath(prefix, addDocument, context);
  builder.addSQL(` || ${literal(asPosition)} ELSE `);
  addReadPath(prefix, addDocument, context);
  builder.addSQL(` || ${literal(asKey)} END`);
};

export const SQLiteJSON = {
  path,
  writePaths,
  addReadPath,
  isPosition,
} as const;
