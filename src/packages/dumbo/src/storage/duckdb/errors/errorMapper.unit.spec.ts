import assert from 'node:assert';
import { it } from 'vitest';
import {
  DumboError,
  IntegrityConstraintViolationError,
  LockNotAvailableError,
  SerializationError,
} from '../../../core';
import { mapDuckDBError } from './errorMapper';

it('maps a lock error to LockNotAvailableError keeping its message and cause', () => {
  const duckdbError = new Error(
    'IO Error: Could not set lock on file "/tmp/a.duckdb": Conflicting lock is held in /usr/local/bin/node (PID 42)',
  );

  const error = mapDuckDBError(duckdbError);

  assert.ok(
    DumboError.isInstanceOf(error, {
      errorType: LockNotAvailableError.ErrorType,
    }),
  );
  assert.strictEqual(error.message, duckdbError.message);
  assert.strictEqual(error.cause, duckdbError);
});

it('maps any other DuckDB error to DumboError keeping its message', () => {
  const duckdbError = new Error(
    'Catalog Error: Table with name missing does not exist!',
  );

  const error = mapDuckDBError(duckdbError);

  assert.ok(DumboError.isInstanceOf(error));
  assert.strictEqual(error.errorType, DumboError.ErrorType);
  assert.strictEqual(error.message, duckdbError.message);
  assert.strictEqual(error.cause, duckdbError);
});

it('maps a constraint violation to IntegrityConstraintViolationError', () => {
  const duckdbErrors = [
    new Error(
      'Constraint Error: Duplicate key "id: 1" violates primary key constraint.',
    ),
    new Error(
      'TransactionContext Error: Failed to commit: PRIMARY KEY or UNIQUE constraint violation: duplicate key "1"',
    ),
  ];

  for (const duckdbError of duckdbErrors) {
    const error = mapDuckDBError(duckdbError);

    assert.ok(
      DumboError.isInstanceOf(error, {
        errorType: IntegrityConstraintViolationError.ErrorType,
      }),
    );
    assert.strictEqual(error.message, duckdbError.message);
    assert.strictEqual(error.cause, duckdbError);
  }
});

it('maps a write conflict to SerializationError', () => {
  const duckdbErrors = [
    new Error('TransactionContext Error: Conflict on update!'),
    new Error(
      'TransactionContext Error: Catalog write-write conflict on create with "users"',
    ),
  ];

  for (const duckdbError of duckdbErrors) {
    const error = mapDuckDBError(duckdbError);

    assert.ok(
      DumboError.isInstanceOf(error, {
        errorType: SerializationError.ErrorType,
      }),
    );
    assert.strictEqual(error.message, duckdbError.message);
    assert.strictEqual(error.cause, duckdbError);
  }
});
