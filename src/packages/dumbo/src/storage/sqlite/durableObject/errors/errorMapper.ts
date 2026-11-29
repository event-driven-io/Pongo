import { ConnectionError, DumboError } from '../../../../core/errors';
import { mapSqliteError } from '../../core/errors';

const isRetryable = (error: Error): boolean =>
  'retryable' in error && error.retryable === true;

const isOverloaded = (error: Error): boolean =>
  'overloaded' in error && error.overloaded === true;

const transientMessages = [
  'NETWORK CONNECTION LOST',
  'STORAGE CAUSED OBJECT TO BE RESET',
  'RESET BECAUSE ITS CODE WAS UPDATED',
];

/**
 * Maps an error thrown by Durable Object SQL storage to a typed DumboError.
 *
 * workerd marks errors that may succeed on a new attempt with `retryable`,
 * and errors of an overloaded Durable Object with `overloaded`, which
 * Cloudflare says not to retry. The messages follow the `shouldRetry` check of
 * https://developers.cloudflare.com/d1/best-practices/retry-queries/.
 * Other errors are mapped by their SQLite result code.
 */
export const mapDurableObjectSQLiteError = (error: unknown): DumboError => {
  if (DumboError.isInstanceOf<DumboError>(error)) return error;

  if (error instanceof Error && !isOverloaded(error)) {
    const upper = error.message.toUpperCase();

    if (
      isRetryable(error) ||
      transientMessages.some((message) => upper.includes(message))
    )
      return new ConnectionError(error.message, error);
  }

  return mapSqliteError(error);
};
