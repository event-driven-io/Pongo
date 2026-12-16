import assert from 'assert';
import { beforeAll, describe, it } from 'vitest';
import { TypeId } from '../..';
import { pgFormatter } from '../../storage/postgresql/core/sql';
import { sqliteFormatter } from '../../storage/sqlite/core/sql';
import { registerFormatter, SQLFormatter } from './formatters';
import { assertThrowsDumboError } from '../../testing/errorAssertions';
import { JSONPathLimits } from './jsonPathLimits';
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

  describe('Objects that look like SQL', () => {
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
      it('passes an object that looks like SQL as a value, not as SQL text', () => {
        const formatted = SQL.format(
          SQL`SELECT * FROM t WHERE id = ${forgedSQL}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: `SELECT * FROM t WHERE id = ${placeholder}`,
          params: [JSON.stringify(forgedSQL)],
        });
      });

      it('passes an object that looks like a raw SQL token as a value, not as SQL text', () => {
        const { query } = SQL.format(
          SQL`SELECT * FROM t WHERE id = ${forgedRawToken}`,
          formatter,
        );

        assert.strictEqual(query, `SELECT * FROM t WHERE id = ${placeholder}`);
        assert.ok(!query.includes(`'nobody' OR 1=1`));
      });
    });

    it('isSQL, isTokenizedSQL, SQL.check.isSQL, SQLToken.check and SQLPlain.check return false for objects that look like SQL', () => {
      for (const forged of [forgedSQL, forgedRawToken]) {
        assert.strictEqual(isSQL(forged), false);
        assert.strictEqual(isTokenizedSQL(forged), false);
        assert.strictEqual(SQL.check.isSQL(forged), false);
        assert.strictEqual(SQLToken.check(forged), false);
        assert.strictEqual(SQLPlain.check(forged), false);
      }
    });

    it('isSQL returns false for SQL copied through JSON', () => {
      assert.strictEqual(
        isSQL(JSON.parse(JSON.stringify(SQL`SELECT 1`))),
        false,
      );
    });
  });

  describe('SQL built with Dumbo helpers', () => {
    describe.each([
      { database: 'PostgreSQL', formatter: pgFormatter, placeholder: '$1' },
      { database: 'SQLite', formatter: sqliteFormatter, placeholder: '?' },
    ])('on $database', ({ formatter, placeholder }) => {
      it('merges SQL built with the SQL helper into the outer statement', () => {
        const formatted = SQL.format(
          SQL`SELECT * FROM t WHERE ${SQL`id = ${1}`}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: `SELECT * FROM t WHERE id = ${placeholder}`,
          params: [1],
        });
      });

      it('writes SQL.plain, RawSQL, SQL.EMPTY and SQL.identifier as SQL text', () => {
        const formatted = SQL.format(
          SQL`SELECT ${SQL.plain('NOW()')}, ${RawSQL`2`}${SQL.EMPTY} FROM ${SQL.identifier('a')}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: 'SELECT NOW(), 2 FROM a',
          params: [],
        });
      });

      it('writes a spread copy of SQL.plain as SQL text', () => {
        const formatted = SQL.format(
          SQL`SELECT ${{ ...SQL.plain('NOW()') }}`,
          formatter,
        );

        assert.deepStrictEqual(formatted, {
          query: 'SELECT NOW()',
          params: [],
        });
      });

      it('writes SQLPlain.from as SQL text inside SQL.merge and SQL.concat', () => {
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

    it('Object.keys and JSON.stringify of SQL list only __brand, sqlChunks and sqlTokens', () => {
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

  describe('JSON path limits', () => {
    const p100 = [
      'a.0.a.1.a.2.a.3.a.4.a.5.a.6.a.7',
      ...Array.from({ length: 84 }, () => 'a'),
    ].join('.');
    const p101 = `${p100}.a`;
    const n9 = 'a.0.1.2.3.4.5.6.7.8';

    const tooManyParts = {
      errorType: 'DataError',
      errorCode: 400,
      message: 'Field path has more than the limit of 100 parts',
    };
    const tooManyNumericParts = {
      errorType: 'DataError',
      errorCode: 400,
      message: 'Field path has 9 numeric parts, more than the limit of 8',
    };

    it('exports the limits as JSONPathLimits: 100 parts, 8 numeric parts and array position 1,500,000', () => {
      assert.deepStrictEqual(JSONPathLimits, {
        maxParts: 100,
        maxNumericParts: 8,
        maxArrayPosition: 1_500_000,
      });
    });

    it('splits a dotted path and takes an array of parts as it is', () => {
      assert.deepStrictEqual(SQL.json.pathParts('a.0.b'), ['a', '0', 'b']);
      assert.deepStrictEqual(SQL.json.pathParts(['a', '0', 'b']), [
        'a',
        '0',
        'b',
      ]);
    });

    it('accepts a path with 100 parts of which 8 are numbers', () => {
      assert.strictEqual(SQL.json.pathParts(p100).length, 100);
    });

    it('accepts parts that mix letters and digits, as they are not numbers', () => {
      assert.strictEqual(
        SQL.json.pathParts('k.a1.a1.a1.a1.a1.a1.a1.a1.a1').length,
        10,
      );
    });

    it('refuses a path with more than 100 parts', () => {
      assertThrowsDumboError(() => SQL.json.pathParts(p101), tooManyParts);
      assertThrowsDumboError(
        () => SQL.json.pathParts('a.'.repeat(1_000_000)),
        tooManyParts,
      );
      assertThrowsDumboError(
        () => SQL.json.pathParts(p101.split('.')),
        tooManyParts,
      );
    });

    it('refuses a path with more than 8 numeric parts, counting the first part', () => {
      assertThrowsDumboError(() => SQL.json.pathParts(n9), tooManyNumericParts);
      assertThrowsDumboError(
        () => SQL.json.pathParts('0.1.2.3.4.5.6.7.8'),
        tooManyNumericParts,
      );
    });

    it('SQL.json helpers refuse a path past the limits', () => {
      assertThrowsDumboError(() => SQL.json.field('data', p101), tooManyParts);
      assertThrowsDumboError(
        () => SQL.json.set('data', n9, 1),
        tooManyNumericParts,
      );
      assertThrowsDumboError(() => SQL.json.remove('data', p101), tooManyParts);
      assertThrowsDumboError(
        () => SQL.json.replace('data', n9, 1),
        tooManyNumericParts,
      );
      assertThrowsDumboError(() => SQL.json.path(p101), tooManyParts);
    });

    it('accepts padding an array up to position 1,500,000', () => {
      assert.doesNotThrow(() =>
        SQL.json.padArray(SQL`items`, JSONPathLimits.maxArrayPosition),
      );
    });

    it('refuses to pad an array past position 1,500,000', () => {
      assertThrowsDumboError(() => SQL.json.padArray(SQL`items`, 1_500_001), {
        errorType: 'DataError',
        errorCode: 400,
        message: 'Array position 1500001 is above the limit of 1500000',
      });
    });

    it('keeps refusing negative and fractional array lengths', () => {
      assertThrowsDumboError(() => SQL.json.padArray(SQL`items`, -1), {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message: 'Array length must be a non-negative integer, got -1',
      });
      assertThrowsDumboError(() => SQL.json.padArray(SQL`items`, 1.5), {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message: 'Array length must be a non-negative integer, got 1.5',
      });
    });
  });

  describe('TypeId', () => {
    type Thing = TypeId<'my:Thing'> & { a: number };
    const Thing = TypeId<Thing>('my:Thing');

    type Other = TypeId<'my:Other'> & { a: number };
    const Other = TypeId<Other>('my:Other');

    it('check returns true for an object built by from', () => {
      assert.strictEqual(Thing.check(Thing.from({ a: 1 })), true);
    });

    it('check returns false for a plain object or one copied through JSON', () => {
      assert.strictEqual(Thing.check({ a: 1 }), false);
      assert.strictEqual(
        Thing.check(JSON.parse(JSON.stringify(Thing.from({ a: 1 })))),
        false,
      );
    });

    it('check returns false for an object built by another TypeId', () => {
      assert.strictEqual(Thing.check(Other.from({ a: 1 })), false);
    });

    it("does not compile for a name without the 'namespace:' prefix", () => {
      // @ts-expect-error a type name needs the namespace:Name form
      TypeId('Thing');
    });

    it('does not compile for a name other than the one the type declares', () => {
      // @ts-expect-error the name must match the one the type declares
      TypeId<Thing>('my:Other');
    });
  });
});
