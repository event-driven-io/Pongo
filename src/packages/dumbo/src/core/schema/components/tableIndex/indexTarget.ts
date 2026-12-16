import { DataError, InvalidOperationError } from '../../../errors';
import {
  SQLToken,
  TextToken,
  VarcharToken,
  type AnyColumnTypeToken,
  type JSONFieldOptions,
  type SQLCollation,
} from '../../../sql';

export type JSONPathIndexTargetOptions = JSONFieldOptions;

export type IndexTarget =
  | Readonly<{
      targetType: 'jsonPath';
      columnName: string;
      path: string | readonly string[];
      type?: AnyColumnTypeToken | undefined;
      collation?: SQLCollation | undefined;
    }>
  | Readonly<{ targetType: 'jsonDocument'; columnName: string }>;

export const jsonPathIndexTarget = (
  columnName: string,
  path: string | readonly string[],
  options: JSONPathIndexTargetOptions = {},
): IndexTarget => {
  const { type, collation } = options;
  if (type !== undefined && !SQLToken.check(type))
    throw new DataError('Expected an SQL token built by Dumbo');
  if (
    collation !== undefined &&
    type !== undefined &&
    !TextToken.check(type) &&
    !VarcharToken.check(type)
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
