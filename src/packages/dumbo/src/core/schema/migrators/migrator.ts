import { type Dumbo, JSONSerializer } from '../..';
import type {
  AnyConnection,
  ConnectionPool,
  InferTimeoutsFromConnection,
  DatabaseTransactionOptions,
} from '../../connections';
import {
  type DatabaseDriverType,
  type DatabaseType,
  fromDatabaseDriverType,
} from '../../drivers';
import { InvalidOperationError, NotRegisteredError } from '../../errors';
import {
  mergeSQLTimeouts,
  type SQLCommandOptions,
  type SQLTimeouts,
  type WithSQLExecutor,
  type SQLExecutor,
  type SQLExecutorCapabilities,
} from '../../execute';
import {
  type DatabaseLock,
  type DatabaseLockOptions,
  NoDatabaseLock,
} from '../../locks';
import type { SQLFormatter, SQLTableReference } from '../../sql';
import { SQL, getFormatter } from '../../sql';
import { tracer } from '../../tracing';
import { getDatabaseMetadata } from '../databaseMetadata/databaseMetadata';
import type { SQLMigration } from '../sqlMigration';
import { migrationTableComponentFor } from './migrationTableComponent';

const MIGRATIONS_LOCK_ID = 999956789;

const maxMigrationNameLength = 255;

declare global {
  var defaultMigratorOptions: Record<
    DatabaseType,
    MigratorOptions<SQLTimeouts>
  >;
}

const defaultMigratorOptions = () =>
  (globalThis.defaultMigratorOptions = globalThis.defaultMigratorOptions ?? {});

export const registerDefaultMigratorOptions = (
  databaseType: DatabaseType,
  options: MigratorOptions<SQLTimeouts>,
): void => {
  defaultMigratorOptions()[databaseType] = options;
};

export const getDefaultMigratorOptionsFromRegistry = (
  databaseType: DatabaseType,
): MigratorOptions<SQLTimeouts> => {
  const options = defaultMigratorOptions()[databaseType];
  if (!options) {
    throw new NotRegisteredError(
      `No default migrator options registered for database type: ${databaseType}`,
    );
  }
  return options;
};

export type MigrationTableOptions = {
  schemaName?: string | undefined;
  tableName?: string | undefined;
};

export type MigrationDryRun<SupportsTransactions extends boolean = boolean> =
  | false
  | (SupportsTransactions extends true ? 'transactional' | 'diff' : 'diff');

export type MigratorOptions<Timeouts extends SQLTimeouts = never> = {
  timeouts?: Timeouts | undefined;
  migrationTable?: MigrationTableOptions | undefined;
  execute?: SQLExecutor<SQLExecutorCapabilities<Timeouts>> | undefined;
  lock?: {
    databaseLock?: DatabaseLock;
    options?: Omit<DatabaseLockOptions, 'lockId'> &
      Partial<Pick<DatabaseLockOptions, 'lockId'>>;
  };
  transactionOptions?: DatabaseTransactionOptions<Timeouts> | undefined;
  dryRun?: MigrationDryRun | undefined;
  ignoreMigrationHashMismatch?: boolean | undefined;
  migrationTimeoutMS?: number | undefined;
  lockTimeoutMS?: number | undefined;
};

type MigrationCommandOptions = Pick<
  SQLCommandOptions<SQLTimeouts>,
  'timeouts' | 'timeoutMS' | 'lockTimeoutMS'
>;

const migrationCommandOptions = (
  options: MigratorOptions<SQLTimeouts>,
): MigrationCommandOptions => ({
  timeouts: options.timeouts,
  timeoutMS: options.migrationTimeoutMS,
  lockTimeoutMS: options.lockTimeoutMS,
});

export type MigrationHashMismatchOptions =
  | {
      ignoreMigrationHashMismatch?: boolean | undefined;
      overrideMigrationHashes?: false | undefined;
    }
  | {
      ignoreMigrationHashMismatch?: true | undefined;
      overrideMigrationHashes: true;
    };

export type RunSQLMigrationsResult = {
  applied: SQLMigration[];
  skipped: SQLMigration[];
};

type PreparedSQLMigration = {
  migration: SQLMigration;
  sqls: SQL[];
  sqlHash: string;
};

type PendingSQLMigration = PreparedSQLMigration & {
  overrideHash: boolean;
  recorded: boolean;
};

export class PendingMigrationsError extends Error {
  readonly pendingMigrations: ReadonlyArray<SQLMigration>;
  constructor(pendingMigrations: ReadonlyArray<SQLMigration>) {
    super(
      `Pending migrations: ${pendingMigrations.map(({ name }) => name).join(', ')}`,
    );
    this.name = 'PendingMigrationsError';
    this.pendingMigrations = Object.freeze([...pendingMigrations]);
  }
}

export const ensureSQLMigrations = async <ConnectionType extends AnyConnection>(
  pool: ConnectionPool<ConnectionType>,
  migrations: ReadonlyArray<SQLMigration>,
  partialOptions?: Partial<
    MigratorOptions<NoInfer<InferTimeoutsFromConnection<ConnectionType>>>
  >,
): Promise<void> => {
  const options = migratorOptionsFor(pool.driverType, partialOptions);
  const history = await readAppliedMigrations(pool, options);
  const { pending } = await inspectSQLMigrations(
    pool.driverType,
    migrations,
    history,
    options,
  );
  if (pending.length)
    throw new PendingMigrationsError(pending.map(({ migration }) => migration));
};

export const runSQLMigrations = async <ConnectionType extends AnyConnection>(
  pool: ConnectionPool<ConnectionType>,
  migrations: ReadonlyArray<SQLMigration>,
  partialOptions?: Partial<
    MigratorOptions<NoInfer<InferTimeoutsFromConnection<ConnectionType>>>
  > &
    MigrationHashMismatchOptions,
): Promise<RunSQLMigrationsResult> => {
  const options = {
    ...migratorOptionsFor(pool.driverType, partialOptions),
    overrideMigrationHashes: partialOptions?.overrideMigrationHashes === true,
  };
  validateMigrationDryRun(pool.driverType, options.dryRun);

  const history = await readAppliedMigrations(pool, options);
  const { prepared, pending } = await inspectSQLMigrations(
    pool.driverType,
    migrations,
    history,
    options,
  );
  if (pending.length === 0 || options.dryRun === 'diff')
    return migrationRunResult(migrations, pending);

  return runPendingSQLMigrations(pool, migrations, prepared, pending, options);
};

const migratorOptionsFor = (
  driverType: DatabaseDriverType,
  partialOptions: Partial<MigratorOptions<SQLTimeouts>> = {},
): MigratorOptions<SQLTimeouts> => {
  const databaseType = fromDatabaseDriverType(driverType).databaseType;
  const defaultOptions = getDefaultMigratorOptionsFromRegistry(databaseType);

  return {
    ...defaultOptions,
    ...partialOptions,
    timeouts: mergeSQLTimeouts(
      defaultOptions.timeouts,
      partialOptions.timeouts,
    ),
    migrationTable:
      partialOptions.migrationTable ?? defaultOptions.migrationTable,
    lock: {
      ...defaultOptions.lock,
      ...partialOptions.lock,
      options: {
        ...defaultOptions.lock?.options,
        ...partialOptions.lock?.options,
      },
    },
    dryRun: partialOptions.dryRun ?? defaultOptions.dryRun,
    ignoreMigrationHashMismatch:
      partialOptions.ignoreMigrationHashMismatch ??
      defaultOptions.ignoreMigrationHashMismatch,
    migrationTimeoutMS:
      partialOptions.migrationTimeoutMS ?? defaultOptions.migrationTimeoutMS,
    lockTimeoutMS: partialOptions.lockTimeoutMS ?? defaultOptions.lockTimeoutMS,
  };
};

const validateMigrationDryRun = (
  driverType: DatabaseDriverType,
  dryRun: MigratorOptions<SQLTimeouts>['dryRun'],
): void => {
  const supportsTransactions =
    getDatabaseMetadata(driverType)?.capabilities.supportsTransactions;
  if (dryRun === 'transactional' && supportsTransactions === false)
    throw new InvalidOperationError(
      `${driverType} does not support transactions, so it cannot run a transactional dry run. Use dryRun: 'diff' instead.`,
    );
};

const runPendingSQLMigrations = async (
  pool: Dumbo,
  migrations: ReadonlyArray<SQLMigration>,
  prepared: ReadonlyArray<PreparedSQLMigration>,
  pending: ReadonlyArray<PendingSQLMigration>,
  options: MigratorOptions<SQLTimeouts> & { overrideMigrationHashes?: boolean },
): Promise<RunSQLMigrationsResult> => {
  validateMigrationNames(pending);

  const databaseLock = options.lock?.databaseLock ?? NoDatabaseLock;
  const lockOptions: DatabaseLockOptions = {
    lockId: MIGRATIONS_LOCK_ID,
    ...options.lock?.options,
  };
  const applyWithLock = (
    execute: SQLExecutor,
    commandOptions: MigrationCommandOptions,
  ) =>
    databaseLock.withAcquire(
      execute,
      async () => {
        const pendingUnderLock =
          databaseLock === NoDatabaseLock
            ? pending
            : selectPendingMigrations(
                prepared,
                await readMigrationHistory(
                  pool.driverType,
                  execute,
                  options.migrationTable,
                  commandOptions,
                ),
                options,
              );
        await applySQLMigrations(
          pool.driverType,
          execute,
          pendingUnderLock,
          options.migrationTable,
          commandOptions,
        );
        return migrationRunResult(migrations, pendingUnderLock);
      },
      lockOptions,
    );

  if (options.execute)
    return applyWithLock(options.execute, migrationCommandOptions(options));

  const transactionOptions = {
    ...options.transactionOptions,
    statementTimeoutMS:
      options.migrationTimeoutMS ??
      options.transactionOptions?.statementTimeoutMS,
    lockTimeoutMS: options.lockTimeoutMS,
    timeouts: mergeSQLTimeouts(
      options.transactionOptions?.timeouts,
      options.timeouts,
    ),
  };
  return pool.withTransaction(
    async ({ execute }: WithSQLExecutor) => ({
      success: options.dryRun !== 'transactional',
      result: await applyWithLock(execute, {}),
    }),
    transactionOptions,
  );
};

const validateMigrationNames = (
  pending: ReadonlyArray<PendingSQLMigration>,
): void => {
  for (const { migration } of pending) {
    if (migration.name.length > maxMigrationNameLength)
      throw new InvalidOperationError(
        `Migration name "${migration.name}" is ${migration.name.length} characters long, exceeding the maximum of ${maxMigrationNameLength} characters.`,
      );
  }
};

const applySQLMigrations = async (
  driverType: DatabaseDriverType,
  execute: SQLExecutor,
  pending: ReadonlyArray<PendingSQLMigration>,
  migrationTableOptions: MigrationTableOptions | undefined,
  commandOptions: MigrationCommandOptions,
): Promise<void> => {
  if (pending.length === 0) return;
  const databaseType = fromDatabaseDriverType(driverType).databaseType;
  const migrationTable = migrationTableComponentFor(migrationTableOptions);
  const migrationTableReference = migrationTable.fullName;
  const formatter = getFormatter(databaseType);
  for (const migration of migrationTable.migrations()) {
    const sqls = migration.sqls.filter(
      (sql) => !rendersNothing(sql, formatter),
    );
    if (sqls.length === 0) continue;
    await execute.batchCommand(sqls, commandOptions);
  }

  for (const { migration, sqlHash, sqls, overrideHash, recorded } of pending) {
    const record = { name: migration.name, sqlHash };
    try {
      await execute.batchCommand(
        [
          recorded
            ? overrideMigrationHashSQL(record, migrationTableReference)
            : recordMigrationSQL(record, migrationTableReference),
          ...sqls,
        ],
        commandOptions,
      );
      tracer.info(
        overrideHash ? 'migration-hash-overridden' : 'migration-applied',
        {
          migrationName: migration.name,
        },
      );
    } catch (error) {
      tracer.error('migration-error', {
        migationName: migration.name,
        error,
      });
      throw error;
    }
  }
};

const migrationRunResult = (
  migrations: ReadonlyArray<SQLMigration>,
  pending: ReadonlyArray<PendingSQLMigration>,
): RunSQLMigrationsResult => {
  const applied = pending
    .filter(({ overrideHash }) => !overrideHash)
    .map(({ migration }) => migration);
  return {
    applied,
    skipped: migrations.filter((migration) => !applied.includes(migration)),
  };
};

export const rendersNothing = (sql: SQL, formatter: SQLFormatter): boolean =>
  formatter.format(sql, { serializer: JSONSerializer }).query.trim().length ===
  0;

export const getMigrationHash = async (
  sqls: SQL[],
  sqlFormatter: SQLFormatter,
): Promise<string> => {
  const content = sqlFormatter.describe(sqls, {
    serializer: JSONSerializer,
  });

  const encoder = new TextEncoder();
  const data = encoder.encode(content);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
};

export const combineMigrations = (
  ...migration: Pick<SQLMigration, 'sqls'>[]
): SQL[] => migration.flatMap((m) => m.sqls);

const readAppliedMigrations = (
  pool: Dumbo,
  options: MigratorOptions<SQLTimeouts>,
): Promise<Map<string, string>> => {
  const { driverType } = pool;
  const { execute, timeouts, migrationTable } = options;
  if (execute || !timeouts)
    return readMigrationHistory(
      driverType,
      execute ?? pool.execute,
      migrationTable,
      migrationCommandOptions(options),
    );

  const { migrationTimeoutMS, lockTimeoutMS } = options;
  const { statementMS, lockMS } = timeouts;
  return pool.withConnection(
    (connection) =>
      readMigrationHistory(driverType, connection.execute, migrationTable, {
        timeoutMS: statementMS === undefined ? migrationTimeoutMS : undefined,
        lockTimeoutMS: lockMS === undefined ? lockTimeoutMS : undefined,
      }),
    { readonly: true, timeouts },
  );
};

const readMigrationHistory = async (
  driverType: DatabaseDriverType,
  execute: SQLExecutor,
  migrationTableOptions: MigrationTableOptions | undefined,
  commandOptions: MigrationCommandOptions,
): Promise<Map<string, string>> => {
  const databaseType = fromDatabaseDriverType(driverType).databaseType;
  const metadata = getDatabaseMetadata(driverType);
  if (!metadata)
    throw new NotRegisteredError(
      `No database metadata registered for database type: ${databaseType}`,
    );

  const migrationTable = migrationTableComponentFor(
    migrationTableOptions,
  ).fullName;
  const migrationTableExists = await metadata.tableExists(
    execute,
    migrationTable.tableName,
    {
      ...commandOptions,
      databaseSchemaName: migrationTableOptions?.schemaName,
    },
  );
  const history = new Map<string, string>();
  if (migrationTableExists) {
    const { rows } = await execute.query<{ name: string; sqlHash: string }>(
      SQL`SELECT name, sql_hash AS "sqlHash" FROM ${migrationTable}`,
      commandOptions,
    );
    for (const { name, sqlHash } of rows) history.set(name, sqlHash);
  }
  return history;
};

const inspectSQLMigrations = async (
  driverType: DatabaseDriverType,
  migrations: ReadonlyArray<SQLMigration>,
  history: ReadonlyMap<string, string>,
  options: MigratorOptions<SQLTimeouts> & { overrideMigrationHashes?: boolean },
): Promise<{
  prepared: PreparedSQLMigration[];
  pending: PendingSQLMigration[];
}> => {
  const databaseType = fromDatabaseDriverType(driverType).databaseType;
  const formatter = getFormatter(databaseType);
  const prepared: PreparedSQLMigration[] = [];
  const pending: PendingSQLMigration[] = [];
  const preparedHashes = new Map<string, string>();
  for (const migration of migrations) {
    const sqls = combineMigrations(migration).filter(
      (sql) => !rendersNothing(sql, formatter),
    );
    if (sqls.length === 0) continue;
    const sqlHash = await getMigrationHash(sqls, formatter);
    if (preparedHashes.get(migration.name) === sqlHash) continue;
    preparedHashes.set(migration.name, sqlHash);
    const preparedMigration = { migration, sqls, sqlHash };
    const pendingMigration = selectPendingMigration(
      preparedMigration,
      history.get(migration.name),
      options,
    );
    prepared.push(preparedMigration);
    if (pendingMigration) pending.push(pendingMigration);
  }
  return { prepared, pending };
};

const selectPendingMigrations = (
  prepared: ReadonlyArray<PreparedSQLMigration>,
  history: ReadonlyMap<string, string>,
  options: MigratorOptions<SQLTimeouts> & { overrideMigrationHashes?: boolean },
): PendingSQLMigration[] =>
  prepared
    .map((migration) =>
      selectPendingMigration(
        migration,
        history.get(migration.migration.name),
        options,
      ),
    )
    .filter((migration) => migration !== undefined);

const selectPendingMigration = (
  { migration, sqls, sqlHash }: PreparedSQLMigration,
  recordedHash: string | undefined,
  options: MigratorOptions<SQLTimeouts> & { overrideMigrationHashes?: boolean },
): PendingSQLMigration | undefined => {
  if (recordedHash === undefined)
    return { migration, sqls, sqlHash, overrideHash: false, recorded: false };

  if (recordedHash === sqlHash) {
    tracer.info('migration-already-applied', {
      migrationName: migration.name,
    });
    return;
  }

  if (options.overrideMigrationHashes)
    return { migration, sqls: [], sqlHash, overrideHash: true, recorded: true };

  if (
    migration.ignoreHashMismatch === true &&
    migration.reapplyOnHashMismatch === true
  )
    return { migration, sqls, sqlHash, overrideHash: false, recorded: true };

  if (
    migration.ignoreHashMismatch !== true &&
    options.ignoreMigrationHashMismatch !== true
  ) {
    const error = new InvalidOperationError(
      `Migration hash mismatch for "${migration.name}". Aborting migration.`,
    );
    tracer.error('migration-error', {
      migationName: migration.name,
      error,
    });
    throw error;
  }

  tracer.warn('migration-hash-mismatch', {
    migrationName: migration.name,
    expectedHash: sqlHash,
    actualHash: recordedHash,
  });
  return undefined;
};

const recordMigrationSQL = (
  migration: { name: string; sqlHash: string },
  migrationTableReference: SQLTableReference,
): SQL =>
  SQL`
      INSERT INTO ${migrationTableReference} (name, sql_hash)
      VALUES (${migration.name}, ${migration.sqlHash})`;

const overrideMigrationHashSQL = (
  migration: { name: string; sqlHash: string },
  migrationTableReference: SQLTableReference,
): SQL =>
  SQL`
      UPDATE ${migrationTableReference}
      SET sql_hash = ${migration.sqlHash}
      WHERE name = ${migration.name}`;
