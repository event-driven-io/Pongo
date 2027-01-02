import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  transactionFactoryWithDbClient,
  InvalidOperationError,
} from '../../../../core';
import type { D1Client, D1Connection } from '../connections';
import type { D1TransactionOptions } from './d1Transaction';
import { d1Transaction } from './d1Transaction';

describe('D1 nested transaction timeout options', () => {
  it('rejects unsupported timeouts before running the nested callback', async () => {
    const client = { withSession: () => Promise.resolve(client) } as D1Client;
    const options: D1TransactionOptions = {
      mode: 'session_based',
      allowNestedTransactions: true,
    };
    const connection = {
      open: () => Promise.resolve(client),
    } as unknown as D1Connection;
    const transaction = transactionFactoryWithDbClient({
      connection: () => connection,
      initTransaction: d1Transaction(),
    }).transaction(options);
    await transaction.begin();
    let called = false;
    try {
      await assert.rejects(
        () =>
          transaction.withTransaction(
            () => {
              called = true;
              return Promise.resolve();
            },
            { timeouts: { busyMS: 50 } } as unknown as D1TransactionOptions,
          ),
        InvalidOperationError,
      );
      assert.equal(called, false);
    } finally {
      await transaction.rollback();
    }
  });
});
