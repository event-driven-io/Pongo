import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { PongoError } from '../errors';
import {
  assertUpdatePathsDoNotConflict,
  DOCUMENT_DOES_NOT_EXIST,
  DOCUMENT_EXISTS,
  NO_CONCURRENCY_CHECK,
  expectedVersionPredicate,
} from './operations';

describe('expectedVersionPredicate', () => {
  it('maps undefined to no predicate', () => {
    assert.deepEqual(expectedVersionPredicate(undefined), { operator: 'none' });
  });

  it('maps NO_CONCURRENCY_CHECK to no predicate', () => {
    assert.deepEqual(expectedVersionPredicate(NO_CONCURRENCY_CHECK), {
      operator: 'none',
    });
  });

  it('maps DOCUMENT_EXISTS to no predicate (existence enforced by the row match)', () => {
    assert.deepEqual(expectedVersionPredicate(DOCUMENT_EXISTS), {
      operator: 'none',
    });
  });

  it('maps DOCUMENT_DOES_NOT_EXIST to _version = 0', () => {
    assert.deepEqual(expectedVersionPredicate(DOCUMENT_DOES_NOT_EXIST), {
      operator: '=',
      value: 0n,
    });
  });

  it('maps a concrete version to _version = that value', () => {
    assert.deepEqual(expectedVersionPredicate(5n), {
      operator: '=',
      value: 5n,
    });
  });
});

describe('update path conflicts', () => {
  it('accepts operators changing different fields', () => {
    assert.doesNotThrow(() =>
      assertUpdatePathsDoNotConflict<Record<string, unknown>>({
        $set: { 'a.b': 1, 'a.c': 2 },
        $unset: { d: '' },
        $inc: { ab: 1 },
        $push: { 'a.bc': 1 },
      }),
    );
  });

  it('rejects two operators changing the same field', () => {
    assert.throws(
      () =>
        assertUpdatePathsDoNotConflict<Record<string, unknown>>({
          $set: { a: 1 },
          $inc: { a: 1 },
        }),
      (error) =>
        error instanceof PongoError &&
        error.message ===
          "Updating the path 'a' would create a conflict at 'a'",
    );
  });

  it('rejects changing a field and a field inside it', () => {
    assert.throws(
      () =>
        assertUpdatePathsDoNotConflict<Record<string, unknown>>({
          $set: { a: {} },
          $push: { 'a.b': 1 },
        }),
      (error) =>
        error instanceof PongoError &&
        error.message ===
          "Updating the path 'a.b' would create a conflict at 'a'",
    );
  });
});
