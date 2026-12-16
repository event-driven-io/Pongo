import { SQL } from '../../../sql';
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

export const jsonPathIndexOf = (
  table: Readonly<{ indexes: Readonly<Record<string, AnyIndexComponent>> }>,
  columnName: string,
  path: string | readonly string[],
): AnyIndexComponent | undefined => {
  const segments = SQL.json.pathParts(path);
  return Object.values(table.indexes).find((index) => {
    const target = index.target;
    if (target?.targetType !== 'jsonPath' || target.columnName !== columnName)
      return false;
    const indexed = SQL.json.pathParts(target.path);
    return (
      indexed.length === segments.length &&
      indexed.every((segment, position) => segment === segments[position])
    );
  });
};
