import { DataError } from '../../../../core';
import { parsePragmasFromConnectionString } from './connectionString';
import {
  DEFAULT_SQLITE_PRAGMA_OPTIONS,
  type SQLitePragmaOptions,
} from './index';

export const mergePragmaOptions = (
  connectionString: string,
  userOptions?: Partial<SQLitePragmaOptions>,
): SQLitePragmaOptions => {
  const connectionStringPragmas =
    parsePragmasFromConnectionString(connectionString);

  return {
    ...DEFAULT_SQLITE_PRAGMA_OPTIONS,
    ...connectionStringPragmas,
    ...userOptions,
  };
};

const pragmaNumber = (pragma: string, value: unknown): number => {
  if (typeof value !== 'number' || !Number.isInteger(value))
    throw new DataError(
      `PRAGMA ${pragma} must be a whole number, got ${String(value)}`,
    );
  return value;
};

const pragmaKeyword = (
  pragma: string,
  value: unknown,
  allowed: readonly string[],
): string => {
  if (typeof value !== 'string' || !allowed.includes(value.toUpperCase()))
    throw new DataError(
      `PRAGMA ${pragma} must be one of ${allowed.join(', ')}, got ${String(value)}`,
    );
  return value;
};

export const buildConnectionPragmaStatements = (
  pragmas: SQLitePragmaOptions,
): Array<{ pragma: string; value: string | number }> => [
  // busy_timeout FIRST - enables waiting on locks for subsequent operations
  {
    pragma: 'busy_timeout',
    value: pragmaNumber('busy_timeout', pragmas.busy_timeout),
  },
  {
    pragma: 'synchronous',
    value: pragmaKeyword('synchronous', pragmas.synchronous, [
      'OFF',
      'NORMAL',
      'FULL',
      'EXTRA',
    ]),
  },
  {
    pragma: 'cache_size',
    value: pragmaNumber('cache_size', pragmas.cache_size),
  },
  { pragma: 'foreign_keys', value: pragmas.foreign_keys ? 'ON' : 'OFF' },
  {
    pragma: 'temp_store',
    value: pragmaKeyword('temp_store', pragmas.temp_store, [
      'DEFAULT',
      'FILE',
      'MEMORY',
    ]),
  },
  ...(pragmas.mmap_size !== undefined
    ? [
        {
          pragma: 'mmap_size',
          value: pragmaNumber('mmap_size', pragmas.mmap_size),
        },
      ]
    : []),
];

export const buildDatabasePragmaStatements = (
  pragmas: SQLitePragmaOptions,
): Array<{ pragma: string; value: string | number }> => [
  {
    pragma: 'journal_mode',
    value: pragmaKeyword('journal_mode', pragmas.journal_mode, [
      'DELETE',
      'TRUNCATE',
      'PERSIST',
      'MEMORY',
      'WAL',
      'OFF',
    ]),
  },
];
