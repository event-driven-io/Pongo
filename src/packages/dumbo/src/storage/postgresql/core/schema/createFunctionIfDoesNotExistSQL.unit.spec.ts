import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { DataError, JSONSerializer, SQL } from '../../../../core';
import { pgFormatter } from '../sql';
import { createFunctionIfDoesNotExistSQL } from './schema';

describe('creating a PostgreSQL function if it does not exist', () => {
  it('renders the SQL that existing migration hashes were recorded for', () => {
    const result = pgFormatter.format(
      createFunctionIfDoesNotExistSQL('answer', SQL`SELECT 42;`, {
        databaseSchemaName: 'crm',
      }),
      { serializer: JSONSerializer },
    );

    assert.equal(
      result.query,
      `
DO $$
BEGIN
IF NOT EXISTS (
  SELECT 1
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'crm'
    AND p.proname = 'answer'
) THEN
  SELECT 42;
END IF;
END $$;
`,
    );
  });

  it('renders the current schema check without a database schema', () => {
    const result = pgFormatter.format(
      createFunctionIfDoesNotExistSQL('answer', SQL`SELECT 42;`),
      { serializer: JSONSerializer },
    );

    assert.equal(
      result.query,
      `
DO $$
BEGIN
IF NOT EXISTS (
  SELECT 1
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = current_schema()
    AND p.proname = 'answer'
) THEN
  SELECT 42;
END IF;
END $$;
`,
    );
  });

  it('writes function names made of letters, digits and underscores, starting with a letter or underscore', () => {
    const result = pgFormatter.format(
      createFunctionIfDoesNotExistSQL('_f1', SQL`SELECT 42;`, {
        databaseSchemaName: 'Abc_2',
      }),
      { serializer: JSONSerializer },
    );

    assert.match(
      result.query,
      /WHERE n\.nspname = 'Abc_2'\n {4}AND p\.proname = '_f1'/,
    );
  });

  it('refuses a function name that could end the DO block or is not a plain name', () => {
    for (const functionName of ['x$$y', 'my-function', '1abc', ''])
      assert.throws(
        () =>
          createFunctionIfDoesNotExistSQL(functionName, SQL`SELECT 42;`, {
            databaseSchemaName: 'public',
          }),
        (error: unknown) =>
          DataError.isInstanceOf(error) &&
          error.message ===
            `Function name "${functionName}" must contain only letters, digits and underscores, and must not start with a digit`,
      );
  });

  it('refuses a schema name that could end the DO block or is not a plain name', () => {
    for (const databaseSchemaName of ['x$$y', 'my schema'])
      assert.throws(
        () =>
          createFunctionIfDoesNotExistSQL('answer', SQL`SELECT 42;`, {
            databaseSchemaName,
          }),
        (error: unknown) =>
          DataError.isInstanceOf(error) &&
          error.message ===
            `Schema name "${databaseSchemaName}" must contain only letters, digits and underscores, and must not start with a digit`,
      );
  });
});
