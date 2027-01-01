import { describe, it } from 'vitest';
import { assertRejectsDumboError } from '../../../testing/errorAssertions';
import { d1Pool } from './pool';

describe('D1 errors', () => {
  it('reports a pool without a database or connection as an InvalidOperationError', async () => {
    const pool = d1Pool({});

    await assertRejectsDumboError(() => pool.connection(), {
      errorType: 'InvalidOperationError',
      errorCode: 400,
      message: 'D1 database or connection is required',
    });
  });
});
