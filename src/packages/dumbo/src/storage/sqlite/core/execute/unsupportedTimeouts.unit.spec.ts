import type {
  D1Database,
  DurableObjectStorage,
} from '@cloudflare/workers-types';
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  InvalidOperationError,
  JSONSerializer,
  SQL,
  type SQLQueryOptions,
} from '../../../../core';
import { d1Client } from '../../d1/connections';
import { cloudflareDurableObjectSQLiteClient } from '../../durableObject/connections';

const options = { timeouts: { busyMS: 10 } } as unknown as SQLQueryOptions<
  Record<string, never>
>;

describe('unsupported Cloudflare SQL timeouts', () => {
  const clients = {
    D1: () =>
      d1Client({ database: {} as D1Database, serializer: JSONSerializer }),
    'Durable Object': () =>
      cloudflareDurableObjectSQLiteClient({
        storage: { sql: {} } as DurableObjectStorage,
        serializer: JSONSerializer,
      }),
  };

  for (const [name, createClient] of Object.entries(clients)) {
    it(`${name} rejects unsupported timeouts before sending queries`, async () => {
      const client = createClient();
      await assert.rejects(
        client.query(SQL`SELECT 1`, options),
        InvalidOperationError,
      );
      await assert.rejects(
        client.batchQuery([SQL`SELECT 1`], options),
        InvalidOperationError,
      );
      await assert.rejects(
        client.command(SQL`CREATE TABLE items (id INTEGER)`, options),
        InvalidOperationError,
      );
      await assert.rejects(
        client.batchCommand([SQL`CREATE TABLE items (id INTEGER)`], options),
        InvalidOperationError,
      );
    });
  }
});
