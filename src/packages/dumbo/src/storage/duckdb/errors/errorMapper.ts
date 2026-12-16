import {
  DumboError,
  IntegrityConstraintViolationError,
  LockNotAvailableError,
} from '../../../core';

const asError = (error: unknown): Error | undefined =>
  error instanceof Error ? error : undefined;

const isLockError = (message: string): boolean =>
  message.includes('Could not set lock');

const isConstraintViolation = (message: string): boolean =>
  message.includes('Constraint Error') ||
  message.includes('constraint violation');

export const mapDuckDBError = (error: unknown): DumboError => {
  if (DumboError.isInstanceOf<DumboError>(error)) return error;

  const message = error instanceof Error ? error.message : String(error);
  const cause = asError(error);

  if (isLockError(message))
    return new LockNotAvailableError({ message, cause });

  if (isConstraintViolation(message))
    return new IntegrityConstraintViolationError({ message, cause });

  return new DumboError({ status: 500, message, cause });
};
