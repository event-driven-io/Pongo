import { DumboError, LockNotAvailableError } from '../../../core';

const asError = (error: unknown): Error | undefined =>
  error instanceof Error ? error : undefined;

const isLockError = (message: string): boolean =>
  message.includes('Could not set lock');

export const mapDuckDBError = (error: unknown): DumboError => {
  if (DumboError.isInstanceOf<DumboError>(error)) return error;

  const message = error instanceof Error ? error.message : String(error);
  const cause = asError(error);

  if (isLockError(message))
    return new LockNotAvailableError({ message, cause });

  return new DumboError({ status: 500, message, cause });
};
