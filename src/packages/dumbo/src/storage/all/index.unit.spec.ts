import { describe, expect, it, vi } from 'vitest';
import { JSONSerializer } from '../../core';
import { assertThrowsDumboError } from '../../testing/errorAssertions';
import { sqlite3DumboDriver } from '../sqlite/sqlite3';
import { dumbo } from './index';

describe('resolving a database driver', () => {
  it('uses the separate driver and forwards its connection and serialization options', async () => {
    const driver = {
      ...sqlite3DumboDriver,
      createPool: vi.fn(sqlite3DumboDriver.createPool),
    };
    const options = Object.freeze({
      fileName: ':memory:',
      serialization: { serializer: JSONSerializer },
      transactionOptions: { allowNestedTransactions: true },
    });
    const pool = dumbo(driver, options);

    try {
      expect(driver.createPool).toHaveBeenCalledExactlyOnceWith({
        ...options,
        driver,
        driverType: driver.driverType,
      });
      expect(pool).toBe(driver.createPool.mock.results[0]?.value);
    } finally {
      await pool.close();
    }
  });

  it('keeps using the driver supplied in the options object', async () => {
    const driver = {
      ...sqlite3DumboDriver,
      createPool: vi.fn(sqlite3DumboDriver.createPool),
    };
    const options = Object.freeze({ driver, fileName: ':memory:' });
    const pool = dumbo(options);

    try {
      expect(driver.createPool).toHaveBeenCalledExactlyOnceWith({
        ...options,
        driverType: driver.driverType,
      });
      expect(pool).toBe(driver.createPool.mock.results[0]?.value);
    } finally {
      await pool.close();
    }
  });

  it('throws a NotRegisteredError when no plugin is registered for the driver type', () => {
    assertThrowsDumboError(
      () =>
        dumbo({
          driverType: 'Unregistered:driver',
          connectionString: 'unregistered://localhost',
        }),
      {
        errorType: 'NotRegisteredError',
        errorCode: 500,
        message: 'No plugin found for driver type: Unregistered:driver',
      },
    );
  });
});
