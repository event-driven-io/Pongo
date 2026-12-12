import assert from 'node:assert';
import { describe, it } from 'vitest';
import {
  flattenQueryPlanNodes,
  formatQueryPlan,
  type SQLQueryPlan,
} from './explain';

describe('query plan helpers', () => {
  const samplePlan: SQLQueryPlan = {
    dialect: 'PostgreSQL',
    lines: ['Limit > Index Scan (users_email_idx)'],
    nodes: [
      {
        operation: 'Limit',
        plans: [
          {
            operation: 'Index Scan',
            relation: 'users',
            indexName: 'users_email_idx',
          },
        ],
      },
    ],
  };

  it('flattens nested query plan nodes in pre-order', () => {
    const flattened = flattenQueryPlanNodes(samplePlan.nodes);
    assert.deepStrictEqual(
      flattened.map((node) => node.operation),
      ['Limit', 'Index Scan'],
    );
  });

  it('formats a query plan showing operations and index names', () => {
    assert.strictEqual(
      formatQueryPlan(samplePlan),
      'Limit > Index Scan (users_email_idx)',
    );
  });

  it('falls back to detail when formatting SQLite-style nodes without index names', () => {
    const sqlitePlan: SQLQueryPlan = {
      dialect: 'SQLite',
      lines: ['SCAN users'],
      nodes: [
        {
          operation: 'SCAN',
          relation: 'users',
          detail: 'SCAN users',
        },
      ],
    };

    assert.strictEqual(formatQueryPlan(sqlitePlan), 'SCAN users');
  });
});
