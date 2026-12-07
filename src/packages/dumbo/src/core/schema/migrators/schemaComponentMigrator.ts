import { JSONSerializer, mergeSQLTimeouts, type SQLTimeouts } from '../..';
import { fromDatabaseDriverType } from '../../drivers';
import type {
  AnyConnection,
  ConnectionPool,
  InferTimeoutsFromConnection,
} from '../../connections';
import { describeSQL, getFormatter } from '../../sql';
import type { AnySchemaComponent } from '../schemaComponent';
import {
  ensureSQLMigrations,
  type MigrationHashMismatchOptions,
  type MigratorOptions,
  runSQLMigrations,
  type RunSQLMigrationsResult,
} from './migrator';

export type SchemaComponentMigratorOptions<
  Component extends AnySchemaComponent = AnySchemaComponent,
  ConnectionType extends AnyConnection = AnyConnection,
> = MigratorOptions<NoInfer<InferTimeoutsFromConnection<ConnectionType>>> & {
  pool: ConnectionPool<ConnectionType>;
  component: Component;
};

export type SchemaComponentMigrateOptions<
  Timeouts extends SQLTimeouts = never,
> = Pick<
  MigratorOptions<Timeouts>,
  'execute' | 'dryRun' | 'migrationTimeoutMS' | 'lockTimeoutMS' | 'timeouts'
> &
  MigrationHashMismatchOptions;

export type SchemaComponentMigrator<
  Component extends AnySchemaComponent = AnySchemaComponent,
  Timeouts extends SQLTimeouts = never,
> = Readonly<{
  component: Component;
  sql(): string;
  print(): void;
  migrate(
    options?: SchemaComponentMigrateOptions<Timeouts>,
  ): Promise<RunSQLMigrationsResult>;
  ensureMigrated(
    options?: Pick<
      MigratorOptions<Timeouts>,
      | 'dryRun'
      | 'ignoreMigrationHashMismatch'
      | 'migrationTimeoutMS'
      | 'lockTimeoutMS'
      | 'timeouts'
    >,
  ): Promise<void>;
}>;

export function schemaComponentMigrator<
  Component extends AnySchemaComponent,
  ConnectionType extends AnyConnection,
>(
  options: SchemaComponentMigratorOptions<Component, ConnectionType>,
): SchemaComponentMigrator<
  Component,
  InferTimeoutsFromConnection<ConnectionType>
>;
export function schemaComponentMigrator<Component extends AnySchemaComponent>(
  options: Omit<
    SchemaComponentMigratorOptions<Component>,
    'timeouts' | 'execute' | 'transactionOptions'
  > &
    MigratorOptions<never>,
): SchemaComponentMigrator<Component, never>;
export function schemaComponentMigrator<
  Component extends AnySchemaComponent,
  ConnectionType extends AnyConnection = AnyConnection,
>(
  options: SchemaComponentMigratorOptions<Component, ConnectionType>,
): SchemaComponentMigrator<
  Component,
  InferTimeoutsFromConnection<ConnectionType>
> {
  const { pool, component, ...configured } = options;
  const databaseType = fromDatabaseDriverType(pool.driverType).databaseType;
  let migrated = false;

  const optionsFor = (
    overrides?: SchemaComponentMigrateOptions<
      InferTimeoutsFromConnection<ConnectionType>
    >,
  ): Partial<MigratorOptions<InferTimeoutsFromConnection<ConnectionType>>> &
    MigrationHashMismatchOptions => ({
    ...configured,
    ...Object.fromEntries(
      Object.entries(overrides ?? {}).filter(
        ([, value]) => value !== undefined,
      ),
    ),
    timeouts: mergeSQLTimeouts(configured.timeouts, overrides?.timeouts),
  });

  const sql = (): string =>
    describeSQL(
      component.migrations().flatMap(({ sqls }) => sqls),
      getFormatter(databaseType),
      JSONSerializer,
    );

  const ensureMigrated = async (
    overrides?: Pick<
      MigratorOptions<InferTimeoutsFromConnection<ConnectionType>>,
      | 'dryRun'
      | 'ignoreMigrationHashMismatch'
      | 'migrationTimeoutMS'
      | 'lockTimeoutMS'
      | 'timeouts'
    >,
  ): Promise<void> => {
    if (migrated) return;
    await ensureSQLMigrations(
      pool,
      component.migrations(),
      optionsFor(overrides),
    );
    migrated = true;
  };

  const migrate = async (
    overrides: SchemaComponentMigrateOptions<
      InferTimeoutsFromConnection<ConnectionType>
    > = {},
  ): Promise<RunSQLMigrationsResult> => {
    const migrations = component.migrations();
    if (migrated) return { applied: [], skipped: [...migrations] };

    const { execute, ...migrationOptions } = optionsFor(overrides);
    const inCallerTransaction = overrides.execute !== undefined;

    const result = await runSQLMigrations(
      pool,
      migrations,
      migrationOptions.dryRun === 'transactional'
        ? migrationOptions
        : { ...migrationOptions, execute },
    );
    if (!migrationOptions.dryRun && !inCallerTransaction) migrated = true;
    return result;
  };

  return Object.freeze({
    component,
    sql,
    print: () => {
      console.log(sql());
    },
    migrate,
    ensureMigrated,
  });
}
