# Dumbo

Dumbo provides relational database connections, SQL queries, and schema migrations for PostgreSQL and SQLite, including sqlite3, Cloudflare D1, and Durable Object storage.

## Timeouts

Pool and connection constructors accept a `timeouts` property. On PostgreSQL, queries, batches, `withConnection()`, transactions, and migrators accept it too. Its fields depend on the driver:

| Driver                    | Option        | Database setting                                                            |
| ------------------------- | ------------- | --------------------------------------------------------------------------- |
| PostgreSQL (`pg`)         | `statementMS` | `statement_timeout`: limits each statement, including lock waits            |
| PostgreSQL (`pg`)         | `lockMS`      | `lock_timeout`: limits each lock acquisition wait                           |
| Native SQLite (`sqlite3`) | `busyMS`      | `busy_timeout`: controls SQLite's busy handler while the database is locked |

SQLite's busy handler and PostgreSQL's lock timeout have different behavior. In SQLite, `busy_timeout` belongs to the connection, and all callers of a pool may share that connection. A temporary change would leak into their calls, so sqlite3 accepts `busyMS` only on the pool or connection constructor and applies it when the connection opens. Passing `timeouts` to a sqlite3 query, `withConnection()`, transaction, or migrator throws `InvalidOperationError`. Cloudflare D1 and Durable Object SQLite do not expose these native timeout controls; their types reject these fields, and passing them at runtime throws `InvalidOperationError`.

Set defaults on the existing pool constructor:

```ts
import { pgPool } from '@event-driven-io/dumbo/pg';
import { sqlite3Pool } from '@event-driven-io/dumbo/sqlite3';

const postgres = pgPool({
  connectionString: 'postgresql://localhost/app',
  timeouts: { statementMS: 60_000, lockMS: 500 },
});

const sqlite = sqlite3Pool({
  fileName: 'app.db',
  timeouts: { busyMS: 500 },
});
```

The connection constructors accept the same driver-specific options. Use an integer from 0 to 2147483647 milliseconds. Zero disables PostgreSQL's timeout. For SQLite, zero disables busy retries, so a lock conflict fails immediately.

On PostgreSQL, pool defaults apply while a connection is in use. Dumbo restores the previous native settings before releasing the connection, so pools with different defaults can share the native pool. `withConnection()`, SQL executor methods, and transaction options accept temporary overrides. An override changes only the supplied fields. Transaction timeouts last until the transaction ends; other overrides are restored when their scope ends, including after failure. If restoring fails, Dumbo logs a warning and discards the connection instead of returning it to the pool.

```ts
await postgres.execute.query(SQL`SELECT * FROM users`, {
  timeouts: { lockMS: 100 },
});

await postgres.withTransaction(
  async ({ execute }) => {
    await execute.command(SQL`UPDATE users SET name = 'Ann' WHERE id = 1`);
  },
  { timeouts: { statementMS: 5_000 } },
);
```

PostgreSQL connection strings can also set native settings through an encoded `options` parameter, such as `?options=-c%20lock_timeout%3D500`. SQLite connection strings accept `busy_timeout`, such as `file:app.db?busy_timeout=500`, and `pragmaOptions.busy_timeout` remains supported. Explicit `timeouts` defaults take precedence over these connection settings.

The existing flat options remain supported: SQL executor `timeoutMS` and `lockTimeoutMS`, transaction `statementTimeoutMS`, and migration `migrationTimeoutMS` and `lockTimeoutMS`. Grouped fields take precedence when both forms specify the same setting.

Common option types such as `SQLQueryOptions` and `MigratorOptions` keep their legacy shape when used without a timeout type argument. To annotate grouped options, use the driver's timeout type, such as `SQLQueryOptions<PgTimeouts>`. Options inferred from a concrete pool already include its supported timeout fields.

## Schema migrations

Describe your schema as a schema component, bind it to a pool with `schemaComponentMigrator()`, and migrate:

```ts
import {
  schemaComponent,
  schemaComponentMigrator,
  SQL,
  sqlMigration,
} from '@event-driven-io/dumbo';

const users = schemaComponent('users', {
  migrations: () => [
    sqlMigration('users:create', [SQL`CREATE TABLE users (id INTEGER)`]),
  ],
});

const migrator = schemaComponentMigrator({ pool, component: users });

await migrator.migrate();
```

`migrate()` applies the migrations that the database hasn't recorded yet, in one transaction, and records them in the `dmb_migrations` table. Each migration runs once. Later calls find it recorded and skip it. After a successful call, the migrator remembers the result and skips the database.

`ensureMigrated()` only reads the same history. When migrations are missing, it throws `PendingMigrationsError`, and its `pendingMigrations` property lists them:

```ts
await migrator.ensureMigrated();
```

Use it in applications whose database user can't create tables, after a deployment step called `migrate()`. If your library has an automatic-migration setting, pick the call from it:

```ts
if (autoMigration === 'CreateOrUpdate') await migrator.migrate();
else if (autoMigration === 'EnsureMigrated') await migrator.ensureMigrated();
```

`MigrationStyle` lists these values: `'CreateOrUpdate'` migrates, `'EnsureMigrated'` only checks, and `'None'` does neither.

### Composing components

A component can contain other components. Its migrations come first, then its children's, in the order you list them:

```ts
const app = schemaComponent('app', {
  components: [users, orders],
});
```

When two components contain a migration with the same name and the same SQL, Dumbo runs it once. With the same name and different SQL, `migrations()` throws `InvalidOperationError` before anything runs.

A migrator is bound to one component and one history table. When either changes, create a new migrator.

### Options

`schemaComponentMigrator()` takes `pool` and `component`, and these optional settings:

- `migrationTable`: the history table as `{ schemaName, tableName }`. The default is `dmb_migrations`.
- `execute`: the executor to read the history and apply migrations on. By default, Dumbo uses the pool and opens a transaction for the migrations.
- `transactionOptions`: options for that transaction.
- `timeouts`: PostgreSQL timeout settings, as described above. They apply to migration statements and history queries.
- `lock`: the database lock taken while migrations run. On PostgreSQL, the default is an advisory lock.
- `dryRun`, `ignoreMigrationHashMismatch`, `migrationTimeoutMS`, `lockTimeoutMS`: described below.

`migrate()` also accepts `timeouts`, `execute`, `dryRun`, `ignoreMigrationHashMismatch`, `overrideMigrationHashes`, `migrationTimeoutMS`, and `lockTimeoutMS` per call. Pass `execute` to run the migrations in your own transaction, so they commit or roll back with it. Because your transaction can still roll back, the next call checks the database again.

### Migration timeouts

On PostgreSQL, use the same fields on `schemaComponentMigrator()` or on each `migrate()` / `ensureMigrated()` call:

```ts
const migrator = schemaComponentMigrator({
  pool: postgres,
  component: users,
  timeouts: { statementMS: 60_000, lockMS: 500 },
});

await migrator.migrate({ timeouts: { lockMS: 100 } });
```

Per-call settings merge with configured settings per field.

A sqlite3 migration waits for the write lock with the busy timeout of its pool. To give migrations a different wait than the rest of the application, run them through their own pool:

```ts
const migrationPool = sqlite3Pool({
  fileName: 'app.db',
  timeouts: { busyMS: 30_000 },
});
await schemaComponentMigrator({
  pool: migrationPool,
  component: users,
}).migrate();
await migrationPool.close();
```

PostgreSQL's `lockMS` limits each lock acquisition wait without limiting execution after acquiring the lock. `statementMS` limits each statement's total lock waiting and execution time. A lock timeout throws `LockNotAvailableError`; a statement timeout throws `QueryCanceledError`. The caller can retry the migration after the blocking transaction ends. The legacy `migrationTimeoutMS` and `lockTimeoutMS` options still set those PostgreSQL settings.

`lock.options.timeoutMS` controls acquiring the advisory lock that coordinates migration runners. It is separate from lock waits inside migration statements. A short lock timeout reduces waiting, but an acquired table lock can still block traffic until the migration transaction ends.

### Previews and dry runs

`sql()` returns the SQL of the component's migrations, and `print()` writes it to the console. Both work without a database connection.

`migrate({ dryRun: 'transactional' })` runs the migrations in a transaction and rolls it back. Drivers without transactions, such as Cloudflare D1, throw `InvalidOperationError` for it. `migrate({ dryRun: 'diff' })` only reads the migration history and returns the migrations it would apply. After a dry run, the next call checks the database again.

### Hash mismatches

Dumbo records a hash of each migration's SQL. If the SQL of a recorded migration changes, `migrate()` and `ensureMigrated()` throw `InvalidOperationError` before they write anything.

To accept the change, set `ignoreMigrationHashMismatch: true` on the migrator or the call, or `ignoreHashMismatch: true` on one migration:

```ts
sqlMigration('users:create', [SQL`CREATE TABLE users (id TEXT)`], {
  ignoreHashMismatch: true,
});
```

Dumbo then treats the migration as applied: the database keeps what the original SQL created, and the history keeps the original hash. So every later check without the option throws again.

To record the new hashes instead, call `migrate()` once with `overrideMigrationHashes`:

```ts
await migrator.migrate({ overrideMigrationHashes: true });
```

Dumbo then writes the new hash of each changed migration into the history, without running its SQL again. It does this in the migration transaction, under the migration lock. Later checks pass without any option. `overrideMigrationHashes` is a per-call option only, and you can't combine it with `ignoreMigrationHashMismatch: false`.

### Concurrent migrations

PostgreSQL uses an advisory lock to run migrations one batch at a time. After acquiring the lock, each run checks migration history again and reports migrations already applied with the same SQL hash as skipped. Calls that find no pending migrations return without taking the lock.

SQLite has no migration lock. Concurrent runs can still fail with `UniqueConstraintError`. Retry the failed call after the other run completes.

### Checking database objects

Tests often need to check that a migration created what it should. Dumbo provides these checks:

- `@event-driven-io/dumbo/postgresql`: `schemaExists`, `tableExists`, `columnExists`, `functionExists`, `indexExists`, and `sequenceExists`.
- `@event-driven-io/dumbo/sqlite`: `tableExists`, `columnExists`, and `indexExists`.

Pass `{ databaseSchemaName }` to look in a specific database schema:

```ts
await columnExists(pool.execute, 'users', 'email', {
  databaseSchemaName: 'crm',
});
```

Without it, PostgreSQL looks in every schema on the `search_path`, and SQLite looks for the plain table name.

In PostgreSQL migrations, `createFunctionIfDoesNotExistSQL()` creates a function only when the database schema doesn't have it yet:

```ts
sqlMigration('answer:create', [
  createFunctionIfDoesNotExistSQL(
    'answer',
    SQL`CREATE FUNCTION crm.answer() RETURNS INTEGER AS $answer$ SELECT 42 $answer$ LANGUAGE SQL;`,
    { databaseSchemaName: 'crm' },
  ),
]);
```

Dumbo runs the definition inside a `DO $$` block, so end it with `;` and quote its body with a named tag such as `$answer$`. Without `databaseSchemaName`, Dumbo checks the current schema, where an unqualified `CREATE FUNCTION` creates the function.

See the [Pongo schema migration guide](../../docs/schema-migrations.md) for how Pongo uses these migrations.
