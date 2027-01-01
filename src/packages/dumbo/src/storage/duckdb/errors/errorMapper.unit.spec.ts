import assert from 'node:assert';
import { describe, it } from 'vitest';
import {
  CheckViolationError,
  ConnectionError,
  DataError,
  DumboError,
  ForeignKeyViolationError,
  InsufficientResourcesError,
  IntegrityConstraintViolationError,
  InvalidOperationError,
  LockNotAvailableError,
  NotNullViolationError,
  QueryCanceledError,
  SerializationError,
  SystemError,
  UniqueConstraintError,
} from '../../../core';
import { mapDuckDBError } from './errorMapper';

const mappings: { to: { ErrorType: string }; messages: string[] }[] = [
  {
    to: UniqueConstraintError,
    messages: [
      'Constraint Error: Duplicate key "id: 1" violates primary key constraint.',
      'Constraint Error: Duplicate key "name: NOT NULL constraint failed" violates unique constraint.',
      'Constraint Error: PRIMARY KEY or UNIQUE constraint violation: duplicate key "7"',
      'Constraint Error: Data contains duplicates on indexed column(s)',
      'TransactionContext Error: Failed to commit: PRIMARY KEY or UNIQUE constraint violation: duplicate key "1"',
    ],
  },
  {
    to: ForeignKeyViolationError,
    messages: [
      'Constraint Error: Violates foreign key constraint because key "id: 9" does not exist in the referenced table',
      'Constraint Error: Violates foreign key constraint because key "id: 1" is still referenced by a foreign key in a different table.',
    ],
  },
  {
    to: NotNullViolationError,
    messages: ['Constraint Error: NOT NULL constraint failed: users."check"'],
  },
  {
    to: CheckViolationError,
    messages: [
      'Constraint Error: CHECK constraint failed on table "users" with expression CHECK((age < 100))',
      'Failed to append: CHECK constraint failed on table "users" with expression CHECK((age < 100))',
    ],
  },
  {
    to: IntegrityConstraintViolationError,
    messages: ['Constraint Error: Merge error condition (id = 1)'],
  },
  {
    to: SerializationError,
    messages: [
      'TransactionContext Error: Conflict on update!',
      'TransactionContext Error: Conflict on tuple deletion!',
      'TransactionContext Error: Catalog write-write conflict on create with "users"',
      'TransactionContext Error: Failed to commit: Transaction conflict: attempting to insert into table "users" but it has been altered by a different transaction',
      'TransactionContext Error: Attempting to modify table users but another transaction has altered this table',
      'TransactionContext Error: Could not commit DROP of "users" because a dependency was created after the transaction started',
    ],
  },
  {
    to: LockNotAvailableError,
    messages: [
      'IO Error: Could not set lock on file "/tmp/a.duckdb": Conflicting lock is held in /usr/local/bin/node (PID 42)',
      'Resource In Use Error: Unique file handle conflict: Cannot attach "a" - the database file "/tmp/a.duckdb" is already attached by database "b"',
    ],
  },
  {
    to: InsufficientResourcesError,
    messages: [
      'Out of Memory Error: could not allocate block of size 256.0 KiB (18.9 MiB/19.0 MiB used)',
      'IO Error: Could not write file "/tmp/a.duckdb": No space left on device',
      'IO Error: Async write failed for range [offset=0, size=5]: {"exception_type":"IO","exception_message":"Could not write file \\"/tmp/a.csv\\": No space left on device","errno":"28"}',
    ],
  },
  {
    to: ConnectionError,
    messages: [
      "HTTP Error: Request returned HTTP 503 for HTTP HEAD to 'https://example.com/users.csv'",
      "HTTP Error: Request returned HTTP 429 for HTTP HEAD to 'https://example.com/users.csv'",
      "IO Error: Could not connect to server error for HTTP HEAD to 'https://example.com/users.csv'",
      "IO Error: Could not resolve hostname error for HTTP HEAD to 'https://example.com/not found.csv'",
      "IO Error: Timeout was reached error for HTTP HEAD to 'https://example.com/users.csv'",
      "IO Error: Could not establish connection error for HTTP HEAD to 'https://example.com/users.csv'",
    ],
  },
  { to: QueryCanceledError, messages: ['INTERRUPT Error: Interrupted!'] },
  {
    to: SystemError,
    messages: [
      'IO Error: Could not read from file "/data/a.duckdb": Input/output error',
    ],
  },
  {
    to: DataError,
    messages: [
      "Conversion Error: Could not convert string 'x' to INT32",
      'Out of Range Error: Overflow in addition of INT64 (9223372036854775807 + 1)!',
      'Invalid Input Error: Values were not provided for the following parameters: 2',
      'Invalid Input Error: Constraint Error: conflict',
      'Sequence Error: nextval: reached maximum value of sequence "ids" (2)',
    ],
  },
  {
    to: InvalidOperationError,
    messages: [
      'Parser Error: syntax error at or near "selec"',
      'Binder Error: Referenced column "nope" not found in FROM clause!',
      'Catalog Error: Table with name missing does not exist!',
      'Dependency Error: Cannot alter entry "users" because there are entries that depend on it.',
      'Not implemented Error: No support for adding CHECK constraints with ALTER TABLE',
      'Permission Error: Cannot access file "/etc/passwd" - file system operations are disabled by configuration',
      "Connection Error: Can't open a connection to same database file with a different configuration than existing connections",
      'Invalid Input Error: Cannot execute statement of type "INSERT" on database "a" which is attached in read-only mode!',
      'TransactionContext Error: Cannot write to database "a" - transaction is launched in read-only mode',
      'TransactionContext Error: Current transaction is aborted (please ROLLBACK)',
      'TransactionContext Error: cannot start a transaction within a transaction',
      'TransactionContext Error: cannot commit - no transaction is active',
      'IO Error: No files found that match the pattern "/nope.parquet"',
      'IO Error: Cannot open file "/nope/a.duckdb": No such file or directory',
      'File Not Found Error: Cannot open file "/nope/a.duckdb": No such file or directory',
      'IO Error: Cannot open file "/root/a.duckdb": Permission denied',
      'IO Error: Could not read from file "/tmp": Is a directory',
      'IO Error: Cannot open database "/tmp/a.duckdb" in read-only mode: database does not exist',
      'IO Error: The file "/tmp/a.duckdb" exists, but it is not a valid DuckDB database file!',
      'IO Error: Extension "/root/nope.duckdb_extension" not found.',
      "HTTP Error: HTTP HEAD error on 'https://example.com/users.csv' (HTTP 404 Not Found)",
      "HTTP Error: HTTP GET error on 'https://example.com/users.csv' (HTTP 403 Forbidden)",
    ],
  },
  {
    to: DumboError,
    messages: [
      'INTERNAL Error: Attempted to access index 1 within vector of size 1',
      'FATAL Error: Failed: database has been invalidated because of a previous fatal error',
      'Data Corruption Error: Corrupt database file: computed checksum does not match stored checksum',
      'Serialization Error: Failed to deserialize: field id mismatch',
      'TransactionContext Error: Failed to commit: Could not write to the write-ahead log',
      'Failed to query: connection disconnected',
    ],
  },
];

describe('mapDuckDBError', () => {
  it.each(
    mappings.flatMap(({ to, messages }) =>
      messages.map((message) => ({ errorType: to.ErrorType, message })),
    ),
  )('maps "$message" to $errorType', ({ errorType, message }) => {
    const duckdbError = new Error(message);

    const error = mapDuckDBError(duckdbError);

    assert.strictEqual(error.errorType, errorType);
    assert.strictEqual(error.message, message);
    assert.strictEqual(error.cause, duckdbError);
  });

  it('keeps an error that is already mapped', () => {
    const mapped = new DataError('wrong value');

    assert.strictEqual(mapDuckDBError(mapped), mapped);
  });
});
