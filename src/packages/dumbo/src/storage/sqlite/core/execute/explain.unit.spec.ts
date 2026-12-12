import assert from 'node:assert';
import { describe, it } from 'vitest';
import { isSQLiteQueryPlan, parseSQLiteQueryPlan } from './explain';

describe('SQLite explain helpers', () => {
  it('builds a nested query plan tree and extracts index and relation metadata', () => {
    const plan = parseSQLiteQueryPlan([
      { id: 2, parent: 0, notused: 0, detail: 'CO-ROUTINE target' },
      {
        id: 5,
        parent: 2,
        notused: 0,
        detail: 'SEARCH users USING INDEX users_email_idx (<expr>=?)',
      },
      { id: 12, parent: 0, notused: 0, detail: 'SCAN target' },
    ]);

    assert.strictEqual(isSQLiteQueryPlan(plan), true);
    assert.strictEqual(plan.dialect, 'SQLite');
    assert.deepStrictEqual(plan.lines, [
      'CO-ROUTINE target',
      'SEARCH users USING INDEX users_email_idx (<expr>=?)',
      'SCAN target',
    ]);
    assert.strictEqual(plan.nodes.length, 2);
    assert.strictEqual(plan.nodes[0]?.operation, 'CO-ROUTINE');
    assert.strictEqual(plan.nodes[0]?.plans?.length, 1);
    assert.strictEqual(plan.nodes[0]?.plans?.[0]?.operation, 'SEARCH');
    assert.strictEqual(plan.nodes[0]?.plans?.[0]?.relation, 'users');
    assert.strictEqual(plan.nodes[0]?.plans?.[0]?.indexName, 'users_email_idx');
    assert.strictEqual(plan.nodes[1]?.operation, 'SCAN');
    assert.strictEqual(plan.nodes[1]?.relation, 'target');
    assert.strictEqual(plan.rows.length, 3);
  });

  it('extracts covering index names cleanly', () => {
    const plan = parseSQLiteQueryPlan([
      {
        id: 3,
        parent: 0,
        notused: 0,
        detail:
          'SEARCH explained USING COVERING INDEX sqlite_autoindex_explained_1 (id=?)',
      },
    ]);

    assert.strictEqual(plan.nodes[0]?.relation, 'explained');
    assert.strictEqual(
      plan.nodes[0]?.indexName,
      'sqlite_autoindex_explained_1',
    );
  });
});
