import { Miniflare } from 'miniflare';
import { describe } from 'vitest';
import { d1Pool } from '..';
import { streamTests } from '../../../streamTests';

describe('Cloudflare D1', () => {
  streamTests({
    open: async () => {
      const miniflare = new Miniflare({
        modules: true,
        script: 'export default { fetch() { return new Response("ok"); } }',
        d1Databases: { DB: 'test-db-id' },
      });
      const pool = d1Pool({
        database: await miniflare.getD1Database('DB'),
        transactionOptions: { mode: 'session_based' },
      });
      return {
        pool,
        close: async () => {
          await pool.close();
          await miniflare.dispose();
        },
      };
    },
  });
});
