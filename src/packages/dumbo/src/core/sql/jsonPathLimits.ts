import { DataError } from '../errors';

export const JSONPathLimits = {
  maxParts: 100,
  maxNumericParts: 8,
  maxArrayPosition: 1_500_000,
} as const;

const isNumericPart = (part: string): boolean => /^[0-9]+$/.test(part);

export const jsonPathParts = (
  path: string | readonly string[],
): readonly string[] => {
  const parts =
    typeof path === 'string'
      ? path.split('.', JSONPathLimits.maxParts + 1)
      : path;
  if (parts.length > JSONPathLimits.maxParts)
    throw new DataError(
      `Field path has more than the limit of ${JSONPathLimits.maxParts} parts`,
    );
  const numericParts = parts.filter(isNumericPart).length;
  if (numericParts > JSONPathLimits.maxNumericParts)
    throw new DataError(
      `Field path has ${numericParts} numeric parts, more than the limit of ${JSONPathLimits.maxNumericParts}`,
    );
  return parts;
};

export const jsonArrayPadLength = (length: unknown): number => {
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0)
    throw new DataError(
      `Array length must be a non-negative integer, got ${String(length)}`,
    );
  if (length > JSONPathLimits.maxArrayPosition)
    throw new DataError(
      `Array position ${length} is above the limit of ${JSONPathLimits.maxArrayPosition}`,
    );
  return length;
};
