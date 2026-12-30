import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { sqlite3Pool, type Sqlite3Pool } from '..';
import { DumboError, InvalidOperationError, SQL } from '../../../../core';

describe('several statements in one SQL on sqlite3', () => {
  let pool: Sqlite3Pool;

  const names = async () =>
    (
      await pool.execute.query<{ name: string }>(
        SQL`SELECT name FROM users ORDER BY name`,
      )
    ).rows.map(({ name }) => name);

  beforeEach(async () => {
    pool = sqlite3Pool({ fileName: ':memory:' });
    await pool.execute.command(SQL`CREATE TABLE users (name TEXT)`);
  });

  afterEach(() => pool.close());

  it('runs all of them and reports the changes of the last one', async () => {
    const { rowCount } = await pool.execute.command(
      SQL`INSERT INTO users VALUES ('a'), ('b'); DELETE FROM users WHERE name = 'a';`,
    );

    assert.strictEqual(rowCount, 1);
    assert.deepStrictEqual(await names(), ['b']);
  });

  it('keeps semicolons in texts, names and comments', async () => {
    await pool.execute.command(
      SQL`CREATE TABLE "a;b" (c TEXT); -- first; comment
          /* second; comment */ INSERT INTO "a;b" VALUES ('it''s; fine');
          INSERT INTO users SELECT c FROM [a;b]`,
    );

    assert.deepStrictEqual(await names(), ["it's; fine"]);
  });

  it('keeps the body of a trigger together', async () => {
    await pool.execute.command(
      SQL`CREATE TEMP TRIGGER copy AFTER INSERT ON users WHEN NEW.name = 'a'
          BEGIN
            INSERT INTO users VALUES (CASE WHEN 1 THEN 'b' END);
            INSERT INTO users VALUES ('c');
          END;
          INSERT INTO users VALUES ('a')`,
    );

    assert.deepStrictEqual(await names(), ['a', 'b', 'c']);
  });

  it('stops at the statement that fails', async () => {
    await assert.rejects(
      pool.execute.command(
        SQL`INSERT INTO users VALUES ('a'); INSERT INTO missing VALUES (1); INSERT INTO users VALUES ('b')`,
      ),
      (error) => DumboError.isInstanceOf(error),
    );

    assert.deepStrictEqual(await names(), ['a']);
  });

  it('refuses them with parameters and runs none', async () => {
    await assert.rejects(
      pool.execute.command(
        SQL`INSERT INTO users VALUES (${'a'}); INSERT INTO users VALUES ('b')`,
      ),
      (error) =>
        DumboError.isInstanceOf(error, {
          errorType: InvalidOperationError.ErrorType,
        }),
    );

    assert.deepStrictEqual(await names(), []);
  });

  it('runs one statement that ends with a semicolon and a comment', async () => {
    await pool.execute.command(
      SQL`INSERT INTO users VALUES (${'a'}); -- the end`,
    );

    assert.deepStrictEqual(await names(), ['a']);
  });
});
