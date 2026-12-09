import type { AnyIndexComponent } from './indexComponent';

export const jsonDocumentIndexOf = (
  table: Readonly<{ indexes: Readonly<Record<string, AnyIndexComponent>> }>,
  columnName: string,
): AnyIndexComponent | undefined =>
  Object.values(table.indexes).find(
    (index) =>
      !index.isUnique &&
      index.target?.targetType === 'jsonDocument' &&
      index.target.columnName === columnName,
  );

const pathSegments = (path: string | readonly string[]): readonly string[] =>
  typeof path === 'string' ? path.split('.') : path;

export const jsonPathIndexOf = (
  table: Readonly<{ indexes: Readonly<Record<string, AnyIndexComponent>> }>,
  columnName: string,
  path: string | readonly string[],
): AnyIndexComponent | undefined => {
  const segments = pathSegments(path);
  return Object.values(table.indexes).find((index) => {
    const target = index.target;
    if (target?.targetType !== 'jsonPath' || target.columnName !== columnName)
      return false;
    const indexed = pathSegments(target.path);
    return (
      indexed.length === segments.length &&
      indexed.every((segment, position) => segment === segments[position])
    );
  });
};
