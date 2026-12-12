import type { DurableObjectStorage } from '@cloudflare/workers-types';
import { rejectSQLTimeouts } from '../../../../core';
import type {
  Connection,
  DatabaseConnectionOptions,
  JSONSerializer,
} from '../../../../core';
import {
  sqliteAmbientClientConnection,
  type SQLiteConnectionTypes,
  type SQLiteDriverType,
} from '../../core';
import { mapDurableObjectSQLiteError } from '../errors';
import {
  cloudflareDurableObjectSQLiteTransactionFactory,
  type CloudflareDurableObjectSQLiteTransaction,
  type CloudflareDurableObjectSQLiteTransactionOptions,
} from '../transactions';
import {
  cloudflareDurableObjectSQLiteClient,
  type CloudflareDurableObjectSQLiteClient,
} from './cloudflareDurableObjectSQLiteClient';

export type CloudflareDurableObjectSQLiteDriverType =
  SQLiteDriverType<'cloudflareDurableObjectSQLite'>;

export const CloudflareDurableObjectSQLiteDriverType: CloudflareDurableObjectSQLiteDriverType =
  'SQLite:cloudflareDurableObjectSQLite';

export type CloudflareDurableObjectSQLiteConnection = Connection<
  CloudflareDurableObjectSQLiteConnection,
  SQLiteConnectionTypes<
    CloudflareDurableObjectSQLiteDriverType,
    CloudflareDurableObjectSQLiteClient,
    CloudflareDurableObjectSQLiteTransaction,
    CloudflareDurableObjectSQLiteConnectionOptions
  >
>;

type CloudflareDurableObjectSQLiteConnectionSource =
  | {
      client: CloudflareDurableObjectSQLiteClient;
      storage?: never;
    }
  | {
      client?: never;
      storage: DurableObjectStorage;
    };

export type CloudflareDurableObjectSQLiteConnectionOptions =
  DatabaseConnectionOptions<
    CloudflareDurableObjectSQLiteDriverType,
    never,
    CloudflareDurableObjectSQLiteTransactionOptions
  > &
    CloudflareDurableObjectSQLiteConnectionSource & {
      serializer: JSONSerializer;
    };

export const cloudflareDurableObjectSQLiteConnection = (
  options: CloudflareDurableObjectSQLiteConnectionOptions,
): CloudflareDurableObjectSQLiteConnection => {
  rejectSQLTimeouts(options.timeouts);
  const connection =
    sqliteAmbientClientConnection<CloudflareDurableObjectSQLiteConnection>({
      driverType: CloudflareDurableObjectSQLiteDriverType,
      client:
        'client' in options && options.client
          ? options.client
          : cloudflareDurableObjectSQLiteClient(options),
      transactionFactory: cloudflareDurableObjectSQLiteTransactionFactory(
        options.serializer,
        options.transactionOptions,
      ),
      serializer: options.serializer,
      errorMapper: mapDurableObjectSQLiteError,
    });

  return connection;
};

export * from './cloudflareDurableObjectSQLiteClient';
