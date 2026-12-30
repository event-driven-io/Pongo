import { Miniflare } from 'miniflare';
import assert from 'node:assert';
import { it } from 'vitest';
import { d1Pool } from '..';
import { SQL } from '../../../../core';

it('explain on D1 does not run the statements after the explained one', async () => {
  const miniflare = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    d1Databases: { DB: 'test-db-id' },
  });
  const pool = d1Pool({ database: await miniflare.getD1Database('DB') });
  try {
    await pool.execute.command(SQL`CREATE TABLE users (id INTEGER)`);
    await pool.execute.command(SQL`INSERT INTO users VALUES (1)`);

    const plan = await pool.execute.explain(
      SQL`SELECT id FROM users; DELETE FROM users`,
    );

    const { rows } = await pool.execute.query(SQL`SELECT id FROM users`);
    assert.deepStrictEqual(rows, [{ id: 1 }]);
    assert.match(plan.lines.join(), /SCAN users/);
  } finally {
    await pool.close();
    await miniflare.dispose();
  }
});
