import { InvalidOperationError } from '../../../errors';
import type { AnyColumnTypeToken, SQLCollation } from '../../../sql';

export type JSONPathIndexTargetOptions = Readonly<{
  type?: AnyColumnTypeToken | undefined;
  collation?: SQLCollation | undefined;
}>;

export type IndexTarget =
  | Readonly<{
      targetType: 'jsonPath';
      columnName: string;
      path: string | readonly string[];
      type?: AnyColumnTypeToken | undefined;
      collation?: SQLCollation | undefined;
    }>
  | Readonly<{ targetType: 'jsonDocument'; columnName: string }>;

const textColumnTypes = ['SQL_COLUMN_TEXT', 'SQL_COLUMN_VARCHAR'];

export const jsonPathIndexTarget = (
  columnName: string,
  path: string | readonly string[],
  options: JSONPathIndexTargetOptions = {},
): IndexTarget => {
  const { type, collation } = options;
  if (
    collation !== undefined &&
    type !== undefined &&
    !textColumnTypes.includes(type.sqlTokenType)
  )
    throw new InvalidOperationError(
      `Collation applies only to text, but the index on "${columnName}" uses ${type.sqlTokenType}`,
    );

  return Object.freeze({
    targetType: 'jsonPath' as const,
    columnName,
    path,
    type,
    collation,
  });
};

export const jsonDocumentIndexTarget = (columnName: string): IndexTarget =>
  Object.freeze({ targetType: 'jsonDocument' as const, columnName });
