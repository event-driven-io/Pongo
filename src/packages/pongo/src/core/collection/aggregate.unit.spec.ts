import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { aggregationStages } from './aggregate';

describe('aggregation stages', () => {
  it('rejects a null stage as a stage without exactly one field', () => {
    assert.throws(() => aggregationStages([null]), {
      errorType: 'PongoError',
      message:
        'A pipeline stage specification object must contain exactly one field.',
    });
  });
});
