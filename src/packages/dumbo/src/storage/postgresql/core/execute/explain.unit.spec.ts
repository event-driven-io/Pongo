import assert from 'node:assert';
import { describe, it } from 'vitest';
import { formatSQL, JSONSerializer, SQL } from '../../../../core';
import { pgFormatter } from '../sql';
import {
  buildPostgreSQLExplainSQL,
  isPostgreSQLQueryPlan,
  parsePostgreSQLQueryPlan,
  type PostgreSQLRawExplainOutput,
} from './explain';

describe('PostgreSQL explain helpers', () => {
  it('defaults to ANALYZE FALSE in JSON format', () => {
    const sql = buildPostgreSQLExplainSQL(SQL`SELECT 1`);
    assert.strictEqual(
      formatSQL(sql, pgFormatter, JSONSerializer).query,
      'EXPLAIN (ANALYZE FALSE, FORMAT JSON) SELECT 1',
    );
  });

  it('includes dialect options when specified', () => {
    const sql = buildPostgreSQLExplainSQL(SQL`SELECT * FROM users`, {
      analyze: true,
      buffers: true,
      costs: false,
      timing: true,
      verbose: true,
      summary: true,
      settings: true,
      wal: true,
    });
    assert.strictEqual(
      formatSQL(sql, pgFormatter, JSONSerializer).query,
      'EXPLAIN (ANALYZE TRUE, BUFFERS TRUE, COSTS FALSE, TIMING TRUE, VERBOSE TRUE, SUMMARY TRUE, SETTINGS TRUE, WAL TRUE, FORMAT JSON) SELECT * FROM users',
    );
  });

  it('parses PostgreSQL JSON explain output into a structured query plan', () => {
    const raw: PostgreSQLRawExplainOutput = {
      Plan: {
        'Node Type': 'ModifyTable',
        'Relation Name': 'users',
        'Shared Hit Blocks': 18,
        'Shared Read Blocks': 2,
        Plans: [
          {
            'Node Type': 'Bitmap Heap Scan',
            'Relation Name': 'users',
            Plans: [
              {
                'Node Type': 'Bitmap Index Scan',
                'Index Name': 'users_email_idx',
                'Index Cond': "((data ->> 'email'::text) = 'a@b.com'::text)",
              },
            ],
          },
        ],
      },
      'Planning Time': 0.25,
      'Execution Time': 0.42,
    };

    const plan = parsePostgreSQLQueryPlan([{ 'QUERY PLAN': [raw] }]);

    assert.strictEqual(isPostgreSQLQueryPlan(plan), true);
    assert.strictEqual(plan.dialect, 'PostgreSQL');
    assert.strictEqual(plan.planningTimeMS, 0.25);
    assert.strictEqual(plan.executionTimeMS, 0.42);
    assert.deepStrictEqual(plan.buffers, {
      sharedHit: 18,
      sharedRead: 2,
      total: 20,
    });
    assert.strictEqual(plan.raw, raw);
    assert.strictEqual(plan.nodes.length, 1);
    assert.strictEqual(plan.nodes[0]?.operation, 'ModifyTable');
    assert.strictEqual(plan.nodes[0]?.relation, 'users');
    assert.strictEqual(
      plan.nodes[0]?.plans?.[0]?.plans?.[0]?.indexName,
      'users_email_idx',
    );
    assert.deepStrictEqual(plan.lines, [
      'ModifyTable on users > Bitmap Heap Scan on users > Bitmap Index Scan (users_email_idx)',
    ]);
  });

  it('keeps the scan direction of PostgreSQL scans', () => {
    const raw: PostgreSQLRawExplainOutput = {
      Plan: {
        'Node Type': 'Limit',
        Plans: [
          {
            'Node Type': 'Index Scan',
            'Scan Direction': 'Backward',
            'Index Name': 'users_pkey',
            'Relation Name': 'users',
          },
        ],
      },
    };

    const plan = parsePostgreSQLQueryPlan([{ 'QUERY PLAN': [raw] }]);

    assert.deepStrictEqual(plan.nodes, [
      {
        operation: 'Limit',
        plans: [
          {
            operation: 'Index Scan',
            scanDirection: 'Backward',
            indexName: 'users_pkey',
            relation: 'users',
          },
        ],
      },
    ]);
  });
});
