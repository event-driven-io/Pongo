import { describe, it } from 'vitest';
import { JSONSerializer } from '../../../core';
import type { DuckDBClient, DuckDBConnection } from '../connections/connection';
import type { DuckDBPoolOptions } from './pool';

const client = {} as DuckDBClient;
const connection = {} as DuckDBConnection;

const accept = (_options: DuckDBPoolOptions): void => {};

describe('DuckDBPoolOptions', () => {
  it('takes a file name, a connection string, a client or a connection', () => {
    accept({ fileName: ':memory:', maxConnections: 2, readonly: true });
    accept({ connectionString: ':memory:', maxConnections: 2, readonly: true });
    accept({ client, transactionOptions: { allowNestedTransactions: true } });
    accept({ connection });
  });

  it('refuses none of them and two at once', () => {
    // @ts-expect-error a file name, a client or a connection is required
    accept({});
    // @ts-expect-error a file name and a connection string both name the database
    accept({ fileName: ':memory:', connectionString: ':memory:' });
    // @ts-expect-error a client is already connected to its file
    accept({ client, fileName: ':memory:' });
    // @ts-expect-error a client is already connected to its file
    accept({ client, connectionString: ':memory:' });
    // @ts-expect-error a connection already has its client
    accept({ connection, client });
  });

  it('refuses options that a supplied client or connection already decided', () => {
    // @ts-expect-error a supplied client is the only connection
    accept({ client, maxConnections: 2 });
    // @ts-expect-error a supplied client is already open
    accept({ client, readonly: true });
    // @ts-expect-error a supplied client is already open
    accept({ client, instanceOptions: { threads: '2' } });
    // @ts-expect-error a connection has its own transaction options
    accept({ connection, transactionOptions: {} });
    // @ts-expect-error a connection has its own serializer
    accept({ connection, serializer: JSONSerializer });
    // @ts-expect-error a connection has its own serializer
    accept({ connection, serialization: { serializer: JSONSerializer } });
    // @ts-expect-error a connection is already connected to its file
    accept({ connection, fileName: ':memory:' });
    // @ts-expect-error a connection is already connected to its file
    accept({ connection, connectionString: ':memory:' });
  });
});
