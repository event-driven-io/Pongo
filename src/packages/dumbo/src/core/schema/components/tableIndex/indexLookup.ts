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
