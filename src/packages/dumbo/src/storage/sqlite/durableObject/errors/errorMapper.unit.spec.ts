import assert from 'assert';
import { describe, it } from 'vitest';
import {
  ConnectionError,
  TransientDatabaseError,
  UniqueConstraintError,
} from '../../../../core/errors';
import { mapDurableObjectSQLiteError } from './errorMapper';

const workerdError = (
  message: string,
  flags: { retryable?: boolean; overloaded?: boolean } = {},
): Error => Object.assign(new Error(message), flags);

describe('mapDurableObjectSQLiteError', () => {
  it('maps an error that workerd marks as retryable to ConnectionError', () => {
    const result = mapDurableObjectSQLiteError(
      workerdError('Internal error', { retryable: true }),
    );
    assert.ok(result instanceof ConnectionError);
    assert.ok(result instanceof TransientDatabaseError);
  });

  it('does not treat an overloaded Durable Object as transient', () => {
    const result = mapDurableObjectSQLiteError(
      workerdError('Durable Object is overloaded. Too many requests queued.', {
        retryable: true,
        overloaded: true,
      }),
    );
    assert.ok(!(result instanceof TransientDatabaseError));
  });

  for (const message of [
    'Network connection lost.',
    'Durable Object storage caused object to be reset.',
    'Durable Object reset because its code was updated.',
  ]) {
    it(`maps "${message}" to ConnectionError`, () => {
      const result = mapDurableObjectSQLiteError(workerdError(message));
      assert.ok(result instanceof ConnectionError);
      assert.ok(result instanceof TransientDatabaseError);
    });
  }

  it('maps SQLite errors by their result code', () => {
    const result = mapDurableObjectSQLiteError(
      workerdError('UNIQUE constraint failed: users.email: SQLITE_CONSTRAINT'),
    );
    assert.ok(result instanceof UniqueConstraintError);
  });

  it('does not treat a file that is not a database as transient', () => {
    const result = mapDurableObjectSQLiteError(
      workerdError('file is not a database: SQLITE_NOTADB'),
    );
    assert.ok(!(result instanceof TransientDatabaseError));
  });
});
