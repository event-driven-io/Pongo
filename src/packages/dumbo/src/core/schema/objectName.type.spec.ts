import { describe, expectTypeOf, it } from 'vitest';
import { dumboSchema } from './index';

describe('typing names PostgreSQL would cut to 63 characters', () => {
  const nameOf63Characters =
    'nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn';
  const nameOf64Characters =
    'nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn';

  it('accepts names of up to 63 characters', () => {
    dumboSchema.index(nameOf63Characters, ['email']);
    dumboSchema.table(nameOf63Characters);
    dumboSchema.schema(nameOf63Characters, {});
  });

  it('rejects literal names longer than 63 characters', () => {
    // @ts-expect-error the index name is longer than 63 characters
    dumboSchema.index(nameOf64Characters, ['email']);
    // @ts-expect-error the table name is longer than 63 characters
    dumboSchema.table(nameOf64Characters);
    // @ts-expect-error the schema name is longer than 63 characters
    dumboSchema.schema(nameOf64Characters, {});
  });

  it('leaves names known only at runtime to the runtime check', () => {
    const runtimeName: string = nameOf64Characters;

    dumboSchema.index(runtimeName, ['email']);
    dumboSchema.table(runtimeName);
    dumboSchema.schema(runtimeName, {});
  });

  it('keeps the declared names in the component types', () => {
    expectTypeOf(
      dumboSchema.index('users_email_idx', ['email']).indexName,
    ).toEqualTypeOf<'users_email_idx'>();
    expectTypeOf(dumboSchema.table('users').tableName).toEqualTypeOf<'users'>();
    expectTypeOf(
      dumboSchema.schema('crm', {}).schemaName,
    ).toEqualTypeOf<'crm'>();
  });
});
