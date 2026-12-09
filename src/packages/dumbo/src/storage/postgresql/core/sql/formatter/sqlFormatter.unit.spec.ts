import assert from 'assert';
import { describe, it } from 'vitest';
import { pgFormatter } from '.';
import { PostgreSQLJSON } from '../json';
import { JSONSerializer } from '../../../../../core';
import {
  SQL,
  SQLTableReference,
  describeSQL,
  formatSQL,
  isSQL,
  isTokenizedSQL,
} from '../../../../../core/sql';

describe('SQLite SQL Tagged Template Literal', () => {
  it('should format identifiers correctly', () => {
    const tableName: string = 'users';
    const columnName: string = 'name';
    const query = SQL`SELECT ${SQL.identifier(columnName)} FROM ${SQL.identifier(tableName)};`;

    // Expected output directly without using sqlite-format
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT name FROM users;',
      params: [],
    });
  });

  it('should format identifiers with CAPS correctly', () => {
    const tableName: string = 'Users';
    const columnName: string = 'Name';
    const query = SQL`SELECT ${SQL.identifier(columnName)} FROM ${SQL.identifier(tableName)};`;

    // Expected output directly without using sqlite-format
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT "Name" FROM "Users";',
      params: [],
    });
  });

  it('should NOT format plain strings without escaping', () => {
    const unsafeString: string = "some'unsafe";
    const query = SQL`SELECT ${SQL.plain(unsafeString)};`;

    // Plain string without escaping
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: "SELECT some'unsafe;",
      params: [],
    });
  });

  it('formats PostgreSQL JSON fields with escaped inline paths', () => {
    const query = SQL`SELECT ${PostgreSQLJSON.field(SQL`data`, "director's.title")}, ${PostgreSQLJSON.textField(SQL`data`, 'address.city')}`;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: `SELECT data #> '{"director''s",title}', data #>> '{address,city}'`,
      params: [],
    });
  });

  it('handles default literal formatting for plain values', () => {
    const name: string = 'John Doe';
    const age: number = 30;
    const query = SQL`INSERT INTO users (name, age) VALUES (${name}, ${age});`;

    // Default literal formatting for plain values
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'INSERT INTO users (name, age) VALUES ($1, $2);',
      params: ['John Doe', 30],
    });
  });

  it('handles mixed types of formatting', () => {
    const name: string = 'John Doe';
    const age: number = 30;
    const table: string = 'users';
    const query = SQL`
      INSERT INTO ${SQL.identifier(table)} (name, age)
      VALUES (${name}, ${age})
      RETURNING name, age;
    `;

    // Mixed formatting for identifiers and literals
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: `
      INSERT INTO users (name, age)
      VALUES ($1, $2)
      RETURNING name, age;
    `,
      params: ['John Doe', 30],
    });
  });

  it('should work with raw SQL', () => {
    const rawQuery = SQL`SELECT * FROM users`;
    assert.strictEqual(isSQL(rawQuery), true);
    assert.strictEqual(isTokenizedSQL(rawQuery), true);
    assert.deepStrictEqual(SQL.format(rawQuery, pgFormatter), {
      query: 'SELECT * FROM users',
      params: [],
    });
  });

  it('should NOT recognize valid SQL using isSQL', () => {
    const validSql = SQL`SELECT * FROM users;`;
    const invalidSql = 'SELECT * FROM users;';

    assert.strictEqual(isSQL(validSql), true);
    assert.strictEqual(isSQL(invalidSql), false);
  });

  describe('SQLite Auto-Detection Features', () => {
    it('should correctly format numbers without quotes', () => {
      const age = 30;
      const query = SQL`SELECT * FROM users WHERE age = ${age};`;
      assert.deepStrictEqual(SQL.format(query, pgFormatter), {
        query: 'SELECT * FROM users WHERE age = $1;',
        params: [30],
      });
    });
  });

  it('should correctly format negative numbers and decimals', () => {
    const temperature = -15.5;
    const price = 99.99;
    const query = SQL`SELECT * FROM data WHERE temperature < ${temperature} AND price = ${price};`;
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM data WHERE temperature < $1 AND price = $2;',
      params: [-15.5, 99.99],
    });
  });

  it('should correctly format boolean values', () => {
    const isActive = true;
    const isDeleted = false;
    const query = SQL`SELECT * FROM users WHERE is_active = ${isActive} AND is_deleted = ${isDeleted};`;
    // SQLite doesn't have a native boolean type, typically uses 1/0
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM users WHERE is_active = $1 AND is_deleted = $2;',
      params: [true, false],
    });
  });

  it('should correctly format strings with quotes', () => {
    const name = "O'Reilly";
    const query = SQL`SELECT * FROM users WHERE last_name = ${name};`;
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM users WHERE last_name = $1;',
      params: ["O'Reilly"],
    });
  });

  it('should correctly format null and undefined values', () => {
    const nullValue = null;
    const undefinedValue = undefined;
    const query = SQL`SELECT * FROM users WHERE middle_name = ${nullValue} OR nickname = ${undefinedValue};`;
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM users WHERE middle_name = $1 OR nickname = $2;',
      params: [null, null],
    });
  });

  it('should correctly format Date objects for SQLite', () => {
    const testDate = new Date('2023-05-15T12:00:00Z');
    const query = SQL`SELECT * FROM events WHERE created_at = ${testDate};`;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM events WHERE created_at = $1;',
      params: ['2023-05-15 12:00:00.000+00'],
    });
  });

  it('should correctly format arrays as comma-separated values', () => {
    const ids = [1, 2, 3];
    const query = SQL`SELECT * FROM users WHERE id IN (${SQL.array(ids, { mode: 'params' })});`;
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM users WHERE id IN ($1, $2, $3);',
      params: [1, 2, 3],
    });
  });

  it('handles arrays differently from PostgreSQL', () => {
    const tags = ['admin', 'user'];
    // SQLite doesn't have the && operator for arrays, so common approach is to use JSON functions or LIKE
    const query = SQL`SELECT * FROM users WHERE json_extract(tags, '$') LIKE ${`%${tags[0]}%`};`;
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: "SELECT * FROM users WHERE json_extract(tags, '$') LIKE $1;",
      params: [`%${tags[0]}%`],
    });
  });

  it('should correctly format BigInt values', () => {
    const bigId = BigInt('9007199254740991');
    const query = SQL`SELECT * FROM large_tables WHERE id = ${bigId};`;
    // SQLite doesn't have special handling for BigInt, usually stringifies
    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM large_tables WHERE id = $1;',
      params: [bigId.toString()],
    });
  });

  it('should correctly format objects as JSON strings', () => {
    const userData = { name: 'John', age: 30, roles: ['admin', 'user'] };
    const query = SQL`INSERT INTO users (data) VALUES (${userData});`;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'INSERT INTO users (data) VALUES ($1);',
      params: [`{"name":"John","age":30,"roles":["admin","user"]}`],
    });
  });

  it('should correctly handle mixed types in a complex query for SQLite', () => {
    const id = 123;
    const name = 'Smith';
    const active = true;
    const createdAt = new Date('2023-01-01T00:00:00Z');
    const tags = ['premium', 'verified'];
    const settings = { notifications: true, theme: 'dark' };

    const query = SQL`
      SELECT * FROM users
      WHERE id = ${id}
      AND last_name = ${name}
      AND is_active = ${active}
      AND created_at > ${createdAt}
      AND (
        json_extract(tags, '$[0]') = ${tags[0]}
        OR json_extract(tags, '$[1]') = ${tags[1]}
      )
      AND json_extract(settings, '$.theme') = ${settings.theme};
    `;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: `
      SELECT * FROM users
      WHERE id = $1
      AND last_name = $2
      AND is_active = $3
      AND created_at > $4
      AND (
        json_extract(tags, '$[0]') = $5
        OR json_extract(tags, '$[1]') = $6
      )
      AND json_extract(settings, '$.theme') = $7;
    `,
      params: [
        id,
        name,
        true,
        '2023-01-01 00:00:00.000+00',
        tags[0],
        tags[1],
        settings.theme,
      ],
    });
  });

  it('should test SQLite-specific RETURNING clause behavior', () => {
    // Note: RETURNING is supported in SQLite 3.35.0 (2021-03-12) and later
    const id = 1;
    const query = SQL`DELETE FROM users WHERE id = ${id} RETURNING id, name;`;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'DELETE FROM users WHERE id = $1 RETURNING id, name;',
      params: [id],
    });
  });

  it('should test SQLite row value syntax', () => {
    const point = [10, 20];
    // SQLite doesn't have native ROW constructor but supports value lists
    const query = SQL`SELECT * FROM points WHERE (x, y) = (${point[0]}, ${point[1]});`;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM points WHERE (x, y) = ($1, $2);',
      params: [10, 20],
    });
  });

  it('should test SQLite UPSERT syntax', () => {
    const name = 'John';
    const age = 30;
    const query = SQL`
        INSERT INTO users (name, age) VALUES (${name}, ${age})
        ON CONFLICT(name) DO UPDATE SET age = ${age};
      `;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: `
        INSERT INTO users (name, age) VALUES ($1, $2)
        ON CONFLICT(name) DO UPDATE SET age = $3;
      `,
      params: [name, age, age],
    });
  });

  it('should test SQLite LIMIT and OFFSET', () => {
    const limit = 10;
    const offset = 20;
    const query = SQL`SELECT * FROM users LIMIT ${limit} OFFSET ${offset};`;

    assert.deepStrictEqual(SQL.format(query, pgFormatter), {
      query: 'SELECT * FROM users LIMIT $1 OFFSET $2;',
      params: [limit, offset],
    });
  });
});

describe('formatting PostgreSQL-specific tokens without calling the formatter methods', () => {
  const users = SQLTableReference.from({
    databaseSchemaName: 'crm',
    tableName: 'users',
  });
  const selectUser = SQL`SELECT * FROM ${users} WHERE name = ${'John'};`;
  const createUsers = SQL`CREATE TABLE users (id ${SQL.column.type.Serial});`;

  it('formats a table reference with SQL.format', () => {
    assert.deepStrictEqual(SQL.format(selectUser, pgFormatter), {
      query: 'SELECT * FROM crm.users WHERE name = $1;',
      params: ['John'],
    });
  });

  it('formats a column type with SQL.format', () => {
    assert.deepStrictEqual(SQL.format(createUsers, pgFormatter), {
      query: 'CREATE TABLE users (id SERIAL);',
      params: [],
    });
  });

  it('describes a table reference with SQL.describe', () => {
    assert.strictEqual(
      SQL.describe(selectUser, pgFormatter),
      `SELECT * FROM crm.users WHERE name = "John";`,
    );
  });

  it('describes a column type with SQL.describe', () => {
    assert.strictEqual(
      SQL.describe(createUsers, pgFormatter),
      'CREATE TABLE users (id SERIAL);',
    );
  });

  it('formats the same as the formatter when calling formatSQL directly', () => {
    const expected = pgFormatter.format([selectUser, createUsers], {
      serializer: JSONSerializer,
    });

    assert.deepStrictEqual(
      formatSQL([selectUser, createUsers], pgFormatter, JSONSerializer),
      expected,
    );
  });

  it('describes the same as the formatter when calling describeSQL directly', () => {
    const expected = pgFormatter.describe([selectUser, createUsers], {
      serializer: JSONSerializer,
    });

    assert.strictEqual(
      describeSQL([selectUser, createUsers], pgFormatter, JSONSerializer),
      expected,
    );
  });
});

describe('casts', () => {
  it('casts a value to an exact number', () => {
    assert.deepStrictEqual(
      SQL.format(
        SQL`${SQL.cast(SQL`price`, SQL.column.type.Numeric)}`,
        pgFormatter,
      ),
      { query: '(price)::NUMERIC', params: [] },
    );
  });
});

describe('pattern matching', () => {
  it('matches a value against a pattern', () => {
    assert.deepStrictEqual(
      SQL.format(SQL`${SQL.like(SQL`name`, 'a%')}`, pgFormatter),
      { query: 'name LIKE $1', params: ['a%'] },
    );
  });

  it('matches a value against any of several patterns', () => {
    assert.deepStrictEqual(
      SQL.format(SQL`${SQL.like(SQL`name`, ['[%', '%.%0'])}`, pgFormatter),
      { query: 'name LIKE ANY ($1::text[])', params: [['[%', '%.%0']] },
    );
  });
});
