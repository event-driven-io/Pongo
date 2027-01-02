import { describe, expectTypeOf, it } from 'vitest';
import type { PgPoolClientConnection } from '../../storage/postgresql/pg';
import type { CloudflareDurableObjectSQLiteConnection } from '../../storage/sqlite/durableObject';
import type { D1Connection } from '../../storage/sqlite/d1';
import type { SQLite3Connection } from '../../storage/sqlite/sqlite3';
import type { OutermostDatabaseTransaction } from './transaction';

type Savepoint = (level: number) => Promise<void>;

describe('driver transaction types', () => {
  it('requires savepoints and timeouts from PostgreSQL', () => {
    type Transaction = OutermostDatabaseTransaction<PgPoolClientConnection>;

    expectTypeOf<Transaction['savepoint']>().toEqualTypeOf<Savepoint>();
    expectTypeOf<Transaction['setTimeouts']>().toBeFunction();
  });

  it('requires savepoints from sqlite3, which has no transaction timeouts', () => {
    type Transaction = OutermostDatabaseTransaction<SQLite3Connection>;

    expectTypeOf<Transaction['savepoint']>().toEqualTypeOf<Savepoint>();
    expectTypeOf<Transaction['setTimeouts']>().toEqualTypeOf<undefined>();
  });

  it('accepts neither from D1 and Durable Objects', () => {
    type D1 = OutermostDatabaseTransaction<D1Connection>;
    type DurableObject =
      OutermostDatabaseTransaction<CloudflareDurableObjectSQLiteConnection>;

    expectTypeOf<D1['savepoint']>().toEqualTypeOf<undefined>();
    expectTypeOf<D1['setTimeouts']>().toEqualTypeOf<undefined>();
    expectTypeOf<DurableObject['savepoint']>().toEqualTypeOf<undefined>();
    expectTypeOf<DurableObject['setTimeouts']>().toEqualTypeOf<undefined>();
  });
});
