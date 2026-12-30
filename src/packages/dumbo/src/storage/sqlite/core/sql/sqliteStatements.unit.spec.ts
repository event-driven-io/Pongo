import assert from 'node:assert';
import { describe, it } from 'vitest';
import { sqliteStatements } from './sqliteStatements';

describe('sqliteStatements', () => {
  it.each([
    { query: 'SELECT 1; SELECT 2', statements: ['SELECT 1;', ' SELECT 2'] },
    { query: 'SELECT 1; ; -- end', statements: ['SELECT 1;'] },
    { query: '-- only; a comment', statements: [] },
    {
      query: `SELECT 'it''s;', "a"";b", \`c;\`, [d;] /* ; */; SELECT 2`,
      statements: [
        `SELECT 'it''s;', "a"";b", \`c;\`, [d;] /* ; */;`,
        ' SELECT 2',
      ],
    },
    {
      query: "SELECT 'not closed; SELECT 2",
      statements: ["SELECT 'not closed; SELECT 2"],
    },
    {
      query:
        'create /* x */ temporary trigger t AFTER INSERT ON a BEGIN SELECT CASE 1 WHEN 1 THEN 2 END; SELECT 1; end; SELECT 2',
      statements: [
        'create /* x */ temporary trigger t AFTER INSERT ON a BEGIN SELECT CASE 1 WHEN 1 THEN 2 END; SELECT 1; end;',
        ' SELECT 2',
      ],
    },
    {
      query: 'CREATE TABLE trigger_log (a); SELECT 1',
      statements: ['CREATE TABLE trigger_log (a);', ' SELECT 1'],
    },
  ])('splits $query', ({ query, statements }) => {
    assert.deepStrictEqual(sqliteStatements(query), statements);
  });
});
