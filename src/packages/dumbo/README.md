# Dumbo

Dumbo provides relational database connections, SQL queries, and schema migrations for PostgreSQL, SQLite (including sqlite3, Cloudflare D1, and Durable Object storage), and DuckDB.

## Timeouts

Pools and connections accept a `timeouts` option, next to `transactionOptions`. Its fields depend on the driver:

| Driver                    | Option        | Database setting                                                |
| ------------------------- | ------------- | --------------------------------------------------------------- |
| PostgreSQL (`pg`)         | `statementMS` | `statement_timeout`: each statement's time, lock waits included |
| PostgreSQL (`pg`)         | `lockMS`      | `lock_timeout`: each wait for a lock                            |
| Native SQLite (`sqlite3`) | `busyMS`      | `busy_timeout`: how long to retry while the database is locked  |

Values are integers from 0 to 2147483647 milliseconds. On PostgreSQL, 0 turns the timeout off. On SQLite, 0 turns retries off, so a locked database fails at once.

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

### PostgreSQL

Queries, batches, `withConnection()`, transactions, and migrators also accept `timeouts`. Their values override the pool's values field by field. A transaction keeps its timeouts until it ends, and other overrides last for their call. Dumbo restores the pool's values before a connection goes back to the native pool, so pools with different timeouts can share one native pool. If the restore fails, Dumbo logs a warning and discards the connection.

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

A lock timeout throws `LockNotAvailableError`, and a statement timeout throws `QueryCanceledError`.

### SQLite

sqlite3 applies `busyMS` when the connection opens. All callers of a sqlite3 pool can share one connection, so `busyMS` is set on the pool or connection only. Passing `timeouts` to a sqlite3 query, `withConnection()`, transaction, or migrator throws `InvalidOperationError`.

Cloudflare D1, Durable Object SQLite and DuckDB have no timeout settings. Their types have no `timeouts` fields, and passing them throws `InvalidOperationError`.

### Other ways to set timeouts

- Connection strings: on PostgreSQL, the encoded `options` parameter, such as `?options=-c%20lock_timeout%3D500`. On SQLite, `busy_timeout`, such as `file:app.db?busy_timeout=500`, or `pragmaOptions.busy_timeout`. The `timeouts` option takes precedence over both.
- Single-value options: `timeoutMS` and `lockTimeoutMS` on queries and commands, `statementTimeoutMS` on transactions, and `migrationTimeoutMS` and `lockTimeoutMS` on migrators set the same PostgreSQL settings. When both forms set the same value, `timeouts` wins.

To type the options yourself, pass the driver's timeout type, such as `SQLQueryOptions<PgTimeouts>`. Without it, `SQLQueryOptions` and the other common option types have no `timeouts` fields. Options inferred from a pool already have its timeout fields.

## Streaming large results

`execute.query` reads the whole result into memory. To read millions of rows, use `execute.stream`. It gives the rows in batches, and the loop reads the next batch only when it's done with the current one:

```ts
for await (const users of pool.execute.stream<{ id: number; name: string }>(
  SQL`SELECT id, name FROM users`,
)) {
  await exportUsers(users);
}
```

`stream` works on every driver, takes the same options as `query` and gives the same values. When the loop ends, stops early or throws, Dumbo closes the stream.

To run other statements inside the loop, stream in a transaction and use its `execute` for them too. The whole loop then needs one connection, and its changes are saved together at the end:

```ts
await pool.withTransaction(async ({ execute }) => {
  for await (const users of execute.stream<{ id: number }>(
    SQL`SELECT id FROM users WHERE active`,
  )) {
    const ids = users.map(({ id }) => id);
    await execute.command(
      SQL`UPDATE users SET notified = true WHERE ${SQL.in('id', ids)}`,
    );
  }
});
```

To save each change on its own instead, use `pool.withConnection` the same way. The table below shows which of them read in parts.

Avoid mixing `pool.execute.stream` with other statements on the pool. On PostgreSQL and DuckDB, the stream keeps one connection until it closes, so the loop needs a second one. If every connection belongs to a stream, all the loops wait for a free one and none can finish.

On PostgreSQL, `timeouts` limit each batch the stream reads, not the time your loop takes or the statements it runs.

Batch sizes vary, so don't rely on them.

Use `stream` to read. Only PostgreSQL can also stream the rows of a statement that changes data, such as `DELETE … RETURNING`. It makes the whole change before it gives the first batch, so stopping the loop early doesn't undo it.

Where a database can't read in parts, `stream` falls back to reading the whole result first and then gives it in batches. Your code still works, but uses as much memory as `query`:

| Driver                | `pool.execute.stream`  | In a transaction       | On a connection you hold |
| --------------------- | ---------------------- | ---------------------- | ------------------------ |
| PostgreSQL            | reads in parts         | reads in parts         | reads everything first   |
| DuckDB                | reads in parts         | reads everything first | reads everything first   |
| SQLite and Cloudflare | reads everything first | reads everything first | reads everything first   |

## Several statements in one SQL

`query`, `command` and `stream` run every statement and return the result of the last one:

```ts
const { rows } = await pool.execute.query(
  SQL`CREATE TEMP TABLE numbers AS SELECT 1 AS n; SELECT n FROM numbers`,
);
```

Use this without parameters: PostgreSQL and sqlite3 refuse several statements that have them. On PostgreSQL, `stream` reads the whole result first when the SQL has several statements. If a statement fails, the ones before it can stay saved, depending on the database, so use a transaction when they belong together. To get every result, or to use parameters, send the statements separately with `batchQuery` or `batchCommand`.

## Failed statements in a transaction

When a statement fails, PostgreSQL aborts the whole transaction. If your code catches the error and carries on, `withTransaction` rolls back and throws `InvalidOperationError`, so lost changes never look saved. To carry on after a failed statement, run it in a nested transaction with savepoints:

```ts
await postgres.withTransaction(
  async (transaction) => {
    await transaction.execute.command(
      SQL`INSERT INTO users (id, name) VALUES (1, 'Ann')`,
    );
    try {
      await transaction.withTransaction(({ execute }) =>
        execute.command(SQL`INSERT INTO audit (user_id) VALUES (1)`),
      );
    } catch (error) {
      console.warn('Audit entry was not saved', error);
    }
  },
  { allowNestedTransactions: true, useSavepoints: true },
);
```

## DuckDB

Install `@duckdb/node-api` 2.0 or newer next to Dumbo and open a pool on a file or on `:memory:`:

```ts
import { duckdbPool } from '@event-driven-io/dumbo/duckdb';

const duckdb = duckdbPool({ fileName: 'app.duckdb' });
```

Pools opened on the same file in one process share one DuckDB instance, so they see each other's writes. Give them the same options: DuckDB refuses to open a file twice with different ones, such as a read-only pool next to a writable one. Another process can't open the file while a writable pool is open. Each `:memory:` pool has its own database.

### Connections

A pool runs up to 3 operations at once, each on its own connection, and the others wait. Change the limit with `maxConnections`:

```ts
const duckdb = duckdbPool({ fileName: 'app.duckdb', maxConnections: 7 });
```

Each running query holds one of Node's worker threads, which file system calls also use. Node has 4 by default, so keep `maxConnections` below that number, or start Node with a higher `UV_THREADPOOL_SIZE`.

### Loading and reading many rows

DuckDB is built for a few large statements, not many small ones. An `INSERT` per row takes about 1 ms each, even inside one transaction. Send the rows as arrays, one per column, and `unnest` them in a single statement. This is about 200 times faster, and `RETURNING` and `ON CONFLICT` still work:

```ts
const users = [
  { id: 1, name: 'Ann' },
  { id: 2, name: 'Bob' },
];

await duckdb.execute.command(SQL`
  INSERT INTO users (id, name)
  SELECT unnest(${users.map(({ id }) => id)}), unnest(${users.map(({ name }) => name)})
`);
```

To look up rows by many values, use `SQL.in`. It sends numbers and booleans as one list. Texts and dates go as one parameter each, because DuckDB doesn't compare a list of texts with a `UUID`, date, timestamp or decimal column. For thousands of texts in a `VARCHAR` column, `native` sends them as one list too, which is about 10 times faster:

```ts
await duckdb.execute.query(
  SQL`SELECT id FROM users WHERE ${SQL.in('name', names, { mode: 'native' })}`,
);
```

For tens of thousands of rows, use DuckDB's appender. `connection.open()` gives the native connection, and the appended rows commit or roll back with the transaction:

```ts
await duckdb.withTransaction(async ({ connection }) => {
  const client = await connection.open();
  const appender = await client.createAppender('users');

  for (const { id, name } of users) {
    appender.appendInteger(id);
    appender.appendVarchar(name);
    appender.endRow();
  }
  appender.closeSync();
});
```

To read millions of rows, use [`execute.stream`](#streaming-large-results) on the pool.

Primary keys and indexes slow down loading: inserting 2 million rows took 11 ms without them and 585 ms with a primary key on an auto-increment column. DuckDB rarely needs indexes for reading, so add keys to keep data correct, not to make queries faster. Create a unique index after a large first load instead of declaring it in the table.

### Memory, threads and files

By default, DuckDB uses all CPU cores and up to 80% of the machine's memory. Other processes, or a container with a memory limit, may need lower values. DuckDB recommends 1 to 4 GB of memory per thread:

```ts
const duckdb = duckdbPool({
  fileName: 'app.duckdb',
  instanceOptions: { threads: '2', memory_limit: '4GB' },
});
```

A database file created by DuckDB 2.0 can't be opened by older versions.

### Result values

| DuckDB type                                                  | JavaScript value              |
| ------------------------------------------------------------ | ----------------------------- |
| `TINYINT`, `SMALLINT`, `INTEGER`, `FLOAT`, `DOUBLE`          | `number`                      |
| `BIGINT`, `HUGEINT`, including `count(*)` and `sum(integer)` | `bigint`                      |
| `DECIMAL`                                                    | `string`, so no digit is lost |
| `DATE`, `TIMESTAMP`, `TIMESTAMPTZ`                           | `Date`                        |
| `TIME`, `UUID`, `VARCHAR`                                    | `string`                      |
| `JSON`                                                       | parsed value                  |
| `LIST`, `ARRAY`                                              | array                         |
| `STRUCT`                                                     | object                        |

A `Date` holds milliseconds, so microseconds are cut off.

### Writing JSON

Pass objects, and arrays of objects, as they are. A `JSON` column stores them as JSON, and `unnest` writes one object per row:

```ts
const items = [
  { sku: 'a', quantity: 2 },
  { sku: 'b', quantity: 1 },
];

await duckdb.execute.command(SQL`INSERT INTO orders (items) VALUES (${items})`);
```

A `null` in an array of objects is stored as JSON `null`, also by `unnest`. To find such rows, compare with `'null'::JSON`, because `IS NULL` finds only SQL `NULL`.

### Write conflicts

DuckDB doesn't make writers wait for each other. When two transactions change the same row, or create the same table, the later one fails at once with `SerializationError`. Transactions that change different rows don't conflict. Dumbo doesn't retry for you, because only your code knows whether it's safe to run again. Run the whole transaction again, not only the failed statement:

```ts
import { DumboError, SerializationError } from '@event-driven-io/dumbo';

const withRetry = async <T>(run: () => Promise<T>, retries = 5): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    const isConflict = DumboError.isInstanceOf(error, {
      errorType: SerializationError.ErrorType,
    });
    if (!isConflict || retries === 0) throw error;
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 50));
    return withRetry(run, retries - 1);
  }
};

await withRetry(() =>
  duckdb.withTransaction(({ execute }) =>
    execute.command(SQL`UPDATE counters SET value = value + 1 WHERE id = 1`),
  ),
);
```

When two transactions insert the same new key at the same time, the later one can also fail with `UniqueConstraintError`, even with `ON CONFLICT`.

### Failed statements in a transaction

When a statement fails, DuckDB aborts the whole transaction, and it has no savepoints to go back to. Let the error leave the transaction. If your code catches it and carries on, `withTransaction` rolls back and throws `InvalidOperationError`, so lost changes never look saved.

### DuckDB migrations

[Schema migrations](#schema-migrations) work on DuckDB, with these differences:

- `AutoIncrement`, `Serial` and `BigSerial` columns of a declared table take their values from a sequence that Dumbo creates with the table, such as `users_id_seq`. The sequence belongs to the table, so dropping the table drops it too. In your own `CREATE TABLE`, create the sequence and use `DEFAULT nextval('users_id_seq')`.
- DuckDB can't index values inside JSON, so JSON path and JSON document indexes throw `InvalidOperationError`. Store the value in its own column and index that.
- DuckDB can't rename a table that has indexes. Drop the indexes first and create them again after.
- There is no migration lock. When two migrations run at once, one of them fails with `SerializationError` and changes nothing. Run it again.
- `VARCHAR(100)` is accepted, but DuckDB doesn't check the length.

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

### Sequences

`AutoIncrement`, `Serial` and `BigSerial` columns number the rows of one table and need no sequence of your own. Declare a sequence when tables share their numbers, or when you need another start or step. List it in the `sequences` of each table that uses it, next to `columns` and `indexes`, and take the column's default from `nextValue`:

```ts
import { dumboSchema, SQL } from '@event-driven-io/dumbo';

const { column, schema, sequence, table } = dumboSchema;
const { BigInteger } = SQL.column.type;

const position = sequence('message_position', { startWith: 1, incrementBy: 1 });

const messages = table('messages', {
  sequences: { position },
  columns: {
    position: column('position', BigInteger, { default: position.nextValue }),
  },
});

const crm = schema('crm', { messages });
```

Dumbo creates the sequence before the table, in the table's database schema. When several tables in one schema list the same sequence, Dumbo creates it once. Dropping a table keeps the sequence, because another table may still use it.

`nextValue` also works in a query. Name the schema when the sequence isn't in the default one:

```ts
await pool.execute.query(
  SQL`SELECT ${position.withDatabaseSchemaName('crm').nextValue} AS next`,
);
```

Sequences work on PostgreSQL and DuckDB. SQLite has none, so `migrate()` throws `InvalidOperationError` there before it changes anything. Use an `AutoIncrement` column instead.

### Options

`schemaComponentMigrator()` takes `pool` and `component`, and these optional settings:

- `migrationTable`: the history table as `{ schemaName, tableName }`. The default is `dmb_migrations`.
- `execute`: the executor to read the history and apply migrations on. By default, Dumbo uses the pool and opens a transaction for the migrations.
- `transactionOptions`: options for that transaction.
- `timeouts`: PostgreSQL timeouts for the migration statements and history reads. See [Timeouts](#timeouts).
- `lock`: the database lock taken while migrations run. On PostgreSQL, the default is an advisory lock.
- `dryRun`, `ignoreMigrationHashMismatch`, `migrationTimeoutMS`, `lockTimeoutMS`: described below.

`migrate()` also accepts `timeouts`, `execute`, `dryRun`, `ignoreMigrationHashMismatch`, `overrideMigrationHashes`, `migrationTimeoutMS`, and `lockTimeoutMS` per call. Pass `execute` to run the migrations in your own transaction, so they commit or roll back with it. Because your transaction can still roll back, the next call checks the database again.

### Migration timeouts

On PostgreSQL, set `timeouts` on `schemaComponentMigrator()` or on each `migrate()` or `ensureMigrated()` call. Per-call values override the migrator's values field by field:

```ts
const migrator = schemaComponentMigrator({
  pool: postgres,
  component: users,
  timeouts: { statementMS: 60_000, lockMS: 500 },
});

await migrator.migrate({ timeouts: { lockMS: 100 } });
```

A migration such as `ALTER TABLE ... ALTER COLUMN ... TYPE` blocks reads and writes on the table while it waits for its lock. A short `lockMS` stops that wait quickly, and a longer `statementMS` still gives the rewrite time to finish. A migration stopped by `lockMS` throws `LockNotAvailableError` and can run again after the blocking transaction ends.

`lock.options.timeoutMS` limits how long a migration waits for the advisory lock that keeps two runners from migrating at once.

A sqlite3 migration waits for the write lock with its pool's `busyMS`. To give migrations a different wait, run them through their own pool:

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
