import { describe, expectTypeOf, it } from 'vitest';
import type { AnyConnection } from '../connections';
import { SQL } from '../sql';
import type { PostgreSQLQueryPlan } from '../../storage/postgresql/core';
import type { pgPool } from '../../storage/postgresql/pg';
import type { SQLiteQueryPlan } from '../../storage/sqlite/core';
import type { d1Pool } from '../../storage/sqlite/d1';
import type { cloudflareDurableObjectSQLitePool } from '../../storage/sqlite/durableObject';
import type { sqlite3Pool } from '../../storage/sqlite/sqlite3';
import type { SQLQueryPlan } from './explain';

describe('driver-specific explain options and query plans', () => {
  it('types PostgreSQL explain options and returns PostgreSQLQueryPlan', () => {
    const check = async (pool: ReturnType<typeof pgPool>) => {
      const plan = await pool.execute.explain(SQL`SELECT 1`, {
        analyze: true,
        buffers: true,
      });
      expectTypeOf(plan).toEqualTypeOf<PostgreSQLQueryPlan>();
      expectTypeOf(plan.executionTimeMS).toEqualTypeOf<number | undefined>();
      expectTypeOf(plan.buffers?.total).toEqualTypeOf<number | undefined>();
    };
    expectTypeOf(check).toBeFunction();
  });

  it('types SQLite explain plans as SQLiteQueryPlan across drivers and rejects PostgreSQL options', () => {
    const check = async (
      sqlite: ReturnType<typeof sqlite3Pool>,
      d1: ReturnType<typeof d1Pool>,
      durableObject: ReturnType<typeof cloudflareDurableObjectSQLitePool>,
    ) => {
      const sqlitePlan = await sqlite.execute.explain(SQL`SELECT 1`);
      expectTypeOf(sqlitePlan).toEqualTypeOf<SQLiteQueryPlan>();
      expectTypeOf(sqlitePlan.rows).toBeArray();

      const d1Plan = await d1.execute.explain(SQL`SELECT 1`);
      expectTypeOf(d1Plan).toEqualTypeOf<SQLiteQueryPlan>();

      const doPlan = await durableObject.execute.explain(SQL`SELECT 1`);
      expectTypeOf(doPlan).toEqualTypeOf<SQLiteQueryPlan>();

      // @ts-expect-error SQLite explain does not accept PostgreSQL-only analyze option
      await sqlite.execute.explain(SQL`SELECT 1`, { analyze: true });
    };
    expectTypeOf(check).toBeFunction();
  });

  it('keeps generic AnyConnection explain strictly dialect-agnostic', () => {
    const check = async (connection: AnyConnection) => {
      const plan = await connection.execute.explain(SQL`SELECT 1`);
      expectTypeOf(plan).toEqualTypeOf<SQLQueryPlan>();

      await connection.execute.explain(SQL`SELECT 1`, {
        // @ts-expect-error Generic connection explain does not accept PostgreSQL-only options
        buffers: true,
      });
    };
    expectTypeOf(check).toBeFunction();
  });
});
