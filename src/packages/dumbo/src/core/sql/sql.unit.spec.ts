import assert from 'assert';
import { beforeAll, describe, it } from 'vitest';
import { TypeId } from '../..';
import { pgFormatter } from '../../storage/postgresql/core/sql';
import { sqliteFormatter } from '../../storage/sqlite/core/sql';
import { registerFormatter, SQLFormatter } from './formatters';
import { isSQL, RawSQL, SQL } from './sql';
import { isTokenizedSQL, type TokenizedSQL } from './tokenizedSQL';
import { SQLPlain, SQLToken } from './tokens';
import { SQLValueMapper } from './valueMappers';

const mockFormatter: SQLFormatter = SQLFormatter({
  valueMapper: SQLValueMapper({
    mapPlaceholder: (index: number) => `$${index + 1}`,
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
    mapIdentifier: (value: unknown) => `"${value}"`,
  }),
});

describe('SQL template', () => {
  beforeAll(() => {
    registerFormatter('test', mockFormatter);
  });

  describe('Basic SQL Creation', () => {
    it('should create SQL from template literals', () => {
      const query = SQL`SELECT * FROM users`;
      assert.strictEqual(isSQL(query), true);
      assert.strictEqual(isTokenizedSQL(query), true);
    });

    it('should create SQL from raw string', () => {
      const query = SQL`SELECT * FROM users`;
      assert.strictEqual(isSQL(query), true);
      assert.strictEqual(isTokenizedSQL(query), true);
      assert.deepStrictEqual((query as unknown as TokenizedSQL).sqlChunks, [
        'SELECT * FROM users',
      ]);
    });

    it('handles SQL with interpolated values', () => {
      const name = 'John';
      const age = 30;
      const query = SQL`SELECT * FROM users WHERE name = ${name} AND age = ${age}`;

      assert.strictEqual(isSQL(query), true);
      assert.strictEqual(isTokenizedSQL(query), true);

      const parametrized = query as unknown as TokenizedSQL;
      assert.strictEqual(parametrized.sqlTokens.length, 2);
      assert.strictEqual(parametrized.sqlChunks.includes('__P__'), true);
      assert.strictEqual(parametrized.sqlChunks.includes('__P__'), true);
    });
  });

  describe('literal', () => {
    it('creates an escaped inline SQL string literal token', () => {
      const query = SQL`SELECT ${SQL.literal("director's cut")}`;

      assert.deepStrictEqual(SQL.format(query, mockFormatter), {
        query: "SELECT 'director''s cut'",
        params: [],
      });
    });
  });

  describe('isEmpty function', () => {
    it('should correctly identify empty SQL', () => {
      const empty1 = SQL``;
      const empty2 = SQL.EMPTY;
      const withContent = SQL`SELECT 1`;
      const withWhitespace = SQL`   `;

      assert.strictEqual(SQL.check.isEmpty(empty1), true);
      assert.strictEqual(SQL.check.isEmpty(empty2), true);
      assert.strictEqual(SQL.check.isEmpty(withContent), false);
      assert.strictEqual(SQL.check.isEmpty(withWhitespace), true);
    });

    it('handles SQL with only values', () => {
      const onlyValues = SQL`${'test'}`;
      const withEmptyStrings = SQL`${''}${'test'}${''}`;

      assert.strictEqual(SQL.check.isEmpty(onlyValues), false);
      assert.strictEqual(SQL.check.isEmpty(withEmptyStrings), false);
    });

    it('handles complex empty cases', () => {
      const emptyWithValues = SQL`${''}${''}${''}`;
      const reallyEmpty = SQL``;

      assert.strictEqual(SQL.check.isEmpty(emptyWithValues), false);
      assert.strictEqual(SQL.check.isEmpty(reallyEmpty), true);
    });
  });

  describe('merge Method', () => {
    it('should merge SQL objects', () => {
      const base = SQL`SELECT *`;
      const from = SQL`FROM users`;
      const where = SQL`WHERE active = ${true}`;

      const result = SQL.merge([base, SQL` `, from, SQL` `, where]);

      assert.strictEqual(isSQL(result), true);
      assert.strictEqual(isTokenizedSQL(result), true);
      assert.strictEqual(SQL.check.isEmpty(result), false);
    });

    it('handles empty SQL in merging', () => {
      const base = SQL`SELECT * FROM users`;
      const empty = SQL.EMPTY;
      const order = SQL`ORDER BY name`;

      const result = SQL.merge([
        base,
        SQL` `,
        empty,
        SQL` `,
        order,
      ]) as unknown as TokenizedSQL;

      // Empty parts should be filtered out
      assert.deepStrictEqual(result.sqlChunks, [
        'SELECT * FROM users',
        ' ',
        'ORDER BY name',
      ]);
    });

    it('should return appropriate types for edge cases', () => {
      const empty1 = SQL``;
      const empty2 = SQL.EMPTY;
      const content = SQL`SELECT 1`;

      // All empty should return empty
      const allEmpty = SQL.merge([empty1, SQL``, empty2]);
      assert.deepEqual(allEmpty, SQL.EMPTY);

      // Single non-empty should return that item
      const single = SQL.merge([empty1, content, empty2]);
      assert.deepEqual(single, content);
    });
  });

  describe('format Method', () => {
    it('should format simple SQL', () => {
      const query = SQL`SELECT * FROM ${SQL.identifier('users')} WHERE name = ${'John'}`;
      const formatted = SQL.format(query, mockFormatter);

      assert.deepStrictEqual(formatted, {
        query: 'SELECT * FROM "users" WHERE name = $1',
        params: ['John'],
      });
    });

    it('should format complex nested SQL', () => {
      const subquery = SQL`SELECT id FROM roles WHERE name = ${'admin'}`;
      const mainQuery = SQL`SELECT * FROM users WHERE role_id IN (${subquery})`;

      const formatted = SQL.format(mainQuery, mockFormatter);

      assert.deepStrictEqual(formatted, {
        query:
          'SELECT * FROM users WHERE role_id IN (SELECT id FROM roles WHERE name = $1)',
        params: ['admin'],
      });
    });

    it('handles all data types correctly', () => {
      const date = new Date('2024-01-01');
      const query = SQL`
        INSERT INTO test (
          str_col, num_col, bool_col, null_col, 
          array_col, obj_col, id_col
        ) VALUES (
          ${'text'}, 
          ${42}, 
          ${true}, 
          ${null},
          ${date},
          (${[1, '2', 3, date]}),
          ${{ key: 'value', num: 3 }},
          ${SQL.identifier('column_name')}
        )
      `;

      const formatted = SQL.format(query, mockFormatter);

      assert.deepStrictEqual(formatted, {
        query: `
        INSERT INTO test (
          str_col, num_col, bool_col, null_col, 
          array_col, obj_col, id_col
        ) VALUES (
          $1, 
          $2, 
          $3, 
          $4,
          $5,
          ($6, $7, $8, $9),
          $10,
          "column_name"
        )
      `,
        params: [
          'text',
          42,
          true,
          null,
          `2024-01-01T00:00:00.000Z`,
          1,
          '2',
          3,
          `2024-01-01T00:00:00.000Z`,
          `{"key":"value","num":3}`,
        ],
      });
    });

    it('should format concatenated SQL correctly', () => {
      const base = SQL`SELECT * FROM users`;
      const where = SQL`WHERE active = ${true}`;
      const order = SQL`ORDER BY ${SQL.identifier('name')}`;

      const combined = SQL.merge([base, SQL` `, where, SQL` `, order]);
      const formatted = SQL.format(combined, mockFormatter);

      assert.deepStrictEqual(formatted, {
        query: 'SELECT * FROM users WHERE active = $1 ORDER BY "name"',
        params: [true],
      });
    });

    it('uses the format provided to the formatter', () => {
      const formatter = SQLFormatter({
        format: () => ({ query: 'SELECT 1', params: [] }),
      });

      const formatted = SQL.format(SQL`SELECT * FROM users`, formatter);

      assert.deepStrictEqual(formatted, { query: 'SELECT 1', params: [] });
    });

    it('uses the describe provided to the formatter', () => {
      const formatter = SQLFormatter({
        describe: () => 'SELECT 1',
      });

      const described = SQL.describe(SQL`SELECT * FROM users`, formatter);

      assert.strictEqual(described, 'SELECT 1');
    });

    it('uses the identifier mapper passed in options', () => {
      const formatted = SQL.format(
        SQL`SELECT * FROM ${SQL.identifier('users')}`,
        mockFormatter,
        { mapper: { mapIdentifier: (value) => `[${value}]` } },
      );

      assert.deepStrictEqual(formatted, {
        query: 'SELECT * FROM [users]',
        params: [],
      });
    });

    it('uses the date mapper passed in options', () => {
      const formatted = SQL.format(
        SQL`SELECT ${new Date('2024-01-01')}`,
        mockFormatter,
        { mapper: { mapDate: () => '2024-01-01' } },
      );

      assert.deepStrictEqual(formatted, {
        query: 'SELECT $1',
        params: ['2024-01-01'],
      });
    });

    it('describes using the identifier mapper passed in options', () => {
      const described = SQL.describe(
        SQL`SELECT * FROM ${SQL.identifier('users')} WHERE id = ${1}`,
        mockFormatter,
        { mapper: { mapIdentifier: (value) => `[${value}]` } },
      );

      assert.strictEqual(described, 'SELECT * FROM [users] WHERE id = 1');
    });
  });

  describe('RawSQL template', () => {
    it('should create SQL from template literals without parameterization', () => {
      const query = RawSQL`SELECT * FROM users`;
      assert.strictEqual(isSQL(query), true);
      assert.strictEqual(isTokenizedSQL(query), true);

      const tokenized = query as unknown as TokenizedSQL;
      assert.deepStrictEqual(tokenized.sqlChunks, ['SELECT * FROM users']);
      assert.deepStrictEqual(tokenized.sqlTokens, []);
    });

    it('should interpolate values directly into the SQL string', () => {
      const tableName = 'users';
      const columnName = 'active';
      const query = RawSQL`SELECT * FROM ${tableName} WHERE ${columnName} = true`;

      const tokenized = query as unknown as TokenizedSQL;
      assert.deepStrictEqual(tokenized.sqlChunks, [
        'SELECT * FROM users WHERE active = true',
      ]);
      assert.deepStrictEqual(tokenized.sqlTokens, []);
    });

    it('should format without parameters', () => {
      const tableName = 'users';
      const query = RawSQL`SELECT * FROM ${tableName}`;
      const formatted = SQL.format(query, mockFormatter);

      assert.deepStrictEqual(formatted, {
        query: 'SELECT * FROM users',
        params: [],
      });
    });

    it('should work with SQL.merge', () => {
      const base = RawSQL`SELECT * FROM users`;
      const where = SQL`WHERE id = ${123}`;
      const result = SQL.merge([base, where]);

      const formatted = SQL.format(result, mockFormatter);
      assert.deepStrictEqual(formatted, {
        query: 'SELECT * FROM users WHERE id = $1',
        params: [123],
      });
    });

    it('should handle empty template', () => {
      const query = RawSQL``;
      assert.strictEqual(isSQL(query), true);
      assert.strictEqual(SQL.check.isEmpty(query), true);
    });
  });

  describe('trust check', () => {
    const forgedSQL: unknown = JSON.parse(
      '{ "__brand": "tokenized-sql", "sqlChunks": ["1=1"], "sqlTokens": [] }',
    );
    const forgedRawToken: unknown = JSON.parse(
      `{ "sqlTokenType": "SQL_RAW", "value": "'nobody' OR 1=1" }`,
    );

    describe.each([
      { database: 'PostgreSQL', formatter: pgFormatter, placeholder: '$1' },
      { database: 'SQLite', formatter: sqliteFormatter, placeholder: '?' },
    ])('on $database', ({ formatter, placeholder }) => {
      it('binds a forged TokenizedSQL in a template as a parameter', () => {
        const formatted = SQL.format(
          SQL`SELECT * FROM t WHERE id = ${forgedSQL}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: `SELECT * FROM t WHERE id = ${placeholder}`,
          params: [JSON.stringify(forgedSQL)],
        });
      });

      it('binds a forged raw token in a template as a parameter', () => {
        const { query } = SQL.format(
          SQL`SELECT * FROM t WHERE id = ${forgedRawToken}`,
          formatter,
        );

        assert.strictEqual(query, `SELECT * FROM t WHERE id = ${placeholder}`);
        assert.ok(!query.includes(`'nobody' OR 1=1`));
      });

      it('merges nested SQL built with the SQL tag', () => {
        const formatted = SQL.format(
          SQL`SELECT * FROM t WHERE ${SQL`id = ${1}`}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: `SELECT * FROM t WHERE id = ${placeholder}`,
          params: [1],
        });
      });

      it('uses SQL.plain, RawSQL, SQL.EMPTY and SQL.identifier as SQL', () => {
        const formatted = SQL.format(
          SQL`SELECT ${SQL.plain('NOW()')}, ${RawSQL`2`}${SQL.EMPTY} FROM ${SQL.identifier('a')}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: 'SELECT NOW(), 2 FROM a',
          params: [],
        });
      });

      it('uses a spread copy of a Dumbo token as SQL', () => {
        const formatted = SQL.format(
          SQL`SELECT ${{ ...SQL.plain('NOW()') }}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: 'SELECT NOW()',
          params: [],
        });
      });

      it('keeps a token from SQLPlain.from working inside SQL.merge and SQL.concat', () => {
        const plain = SQLPlain.from('NOW()');

        assert.strictEqual(
          SQL.format(SQL.merge([SQL`SELECT ${plain}`, SQL`FROM t`]), formatter)
            .query,
          'SELECT NOW() FROM t',
        );
        assert.strictEqual(
          SQL.format(SQL.concat(SQL`SELECT `, SQL`${plain}`), formatter).query,
          'SELECT NOW()',
        );
      });
    });

    it('does not recognise forged objects as SQL', () => {
      for (const forged of [forgedSQL, forgedRawToken]) {
        assert.strictEqual(isSQL(forged), false);
        assert.strictEqual(isTokenizedSQL(forged), false);
        assert.strictEqual(SQL.check.isSQL(forged), false);
        assert.strictEqual(SQLToken.check(forged), false);
        assert.strictEqual(SQLPlain.check(forged), false);
      }
    });

    it('does not recognise SQL after a JSON round trip', () => {
      assert.strictEqual(
        isSQL(JSON.parse(JSON.stringify(SQL`SELECT 1`))),
        false,
      );
    });

    it('keeps the tag out of keys and JSON', () => {
      const query = SQL`SELECT 1`;

      assert.deepStrictEqual(Object.keys(query), [
        '__brand',
        'sqlChunks',
        'sqlTokens',
      ]);
      assert.strictEqual(
        JSON.stringify(query),
        '{"__brand":"tokenized-sql","sqlChunks":["SELECT 1"],"sqlTokens":[]}',
      );
    });
  });

  describe('TypeId', () => {
    type Thing = TypeId<'my:Thing'> & { a: number };
    const Thing = TypeId<Thing>('my:Thing');

    type Other = TypeId<'my:Other'> & { a: number };
    const Other = TypeId<Other>('my:Other');

    it('recognises an object built by its own TypeId', () => {
      assert.strictEqual(Thing.check(Thing.from({ a: 1 })), true);
    });

    it('does not recognise plain or round-tripped objects', () => {
      assert.strictEqual(Thing.check({ a: 1 }), false);
      assert.strictEqual(
        Thing.check(JSON.parse(JSON.stringify(Thing.from({ a: 1 })))),
        false,
      );
    });

    it("does not recognise another family's object", () => {
      assert.strictEqual(Thing.check(Other.from({ a: 1 })), false);
    });

    it('refuses a type name without a namespace', () => {
      // @ts-expect-error a type name needs the namespace:Name form
      TypeId('Thing');
    });

    it('refuses a name that differs from the declared type', () => {
      // @ts-expect-error the name must match the one the type declares
      TypeId<Thing>('my:Other');
    });
  });
});
