import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, it } from 'vitest';
import {
  dumboSchema,
  DumboError,
  indexComponent,
  jsonPathIndexTarget,
  PendingMigrationsError,
  runSQLMigrations,
  schemaComponentMigrator,
  SerializationError,
  SQL,
  sqlMigration,
} from '../../../core';
import { duckdbPool, tableExists, type DuckDBPool } from '../../../duckdb';

const { column, index, table, database, schema } = dumboSchema;
const { AutoIncrement, BigSerial, Integer, JSON, Serial, Text, Varchar } =
  SQL.column.type;

let directory: string;
let pool: DuckDBPool;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dumbo-duckdb-'));
  pool = duckdbPool({ fileName: path.join(directory, 'test.duckdb') });
});

afterEach(async () => {
  await pool.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

const users = table('users', {
  columns: {
    id: column('id', AutoIncrement({ primaryKey: true })),
    name: column('name', Varchar(100), { notNull: true }),
    profile: column('profile', JSON<{ city: string }>(), {
      notNull: true,
      default: SQL.plain(`'{}'`),
    }),
  },
  indexes: { users_name: index('users_name', ['name']) },
});

const indexNames = async () =>
  (
    await pool.execute.query<{ index_name: string }>(
      SQL`SELECT index_name FROM duckdb_indexes() ORDER BY index_name`,
    )
  ).rows.map(({ index_name }) => index_name);

it('migrates a declared table with its index once', async () => {
  const migrator = () => schemaComponentMigrator({ pool, component: users });

  await assert.rejects(
    migrator().ensureMigrated(),
    (error) => error instanceof PendingMigrationsError,
  );
  const first = await migrator().migrate();
  const second = await migrator().migrate();
  await migrator().ensureMigrated();

  assert.strictEqual(first.applied.length, 2);
  assert.deepStrictEqual(second.applied, []);
  assert.deepStrictEqual(await indexNames(), ['users_name']);
});

it('numbers rows of each table on its own', async () => {
  const columnsWith = (
    type: ReturnType<typeof AutoIncrement> | typeof Serial,
  ) => ({
    id: column('id', type),
    name: column('name', Text),
  });
  const orders = table('orders', { columns: columnsWith(Serial) });
  await schemaComponentMigrator({
    pool,
    component: database('app', { tables: { users, orders } }),
  }).migrate();

  const insertedUsers = await pool.execute.command(
    SQL`INSERT INTO users (name) VALUES ('Ann'), ('Bob') RETURNING id, profile`,
  );
  const insertedOrders = await pool.execute.command(
    SQL`INSERT INTO orders (name) VALUES ('first') RETURNING id`,
  );

  assert.deepStrictEqual(insertedUsers.rows, [
    { id: 1, profile: {} },
    { id: 2, profile: {} },
  ]);
  assert.deepStrictEqual(insertedOrders.rows, [{ id: 1 }]);
});

it('numbers rows from one again after the table is dropped and created', async () => {
  const createTable = (tableName: string) =>
    runSQLMigrations(pool, [...schema('crm', { users }).migrations()], {
      migrationTable: { tableName },
    });
  const insertUser = async () =>
    (
      await pool.execute.command(
        SQL`INSERT INTO crm.users (name) VALUES ('Ann') RETURNING id`,
      )
    ).rows;
  await createTable('first_history');
  await insertUser();

  await pool.execute.command(SQL`DROP TABLE crm.users`);
  await createTable('second_history');

  assert.deepStrictEqual(await insertUser(), [{ id: 1 }]);
});

it('creates tables and the migration history in named schemas', async () => {
  const events = table('events', {
    columns: { position: column('position', BigSerial, { primaryKey: true }) },
  });
  await schemaComponentMigrator({
    pool,
    component: schema('order', { events }),
    migrationTable: { schemaName: 'audit', tableName: 'history' },
  }).migrate();

  const inserted = await pool.execute.command(
    SQL`INSERT INTO "order".events DEFAULT VALUES RETURNING position`,
  );

  assert.deepStrictEqual(inserted.rows, [{ position: 1n }]);
  assert.strictEqual(
    await tableExists(pool.execute, 'history', { databaseSchemaName: 'audit' }),
    true,
  );
  assert.strictEqual(await tableExists(pool.execute, 'dmb_migrations'), false);
});

it('leaves nothing behind after a transactional dry run', async () => {
  const result = await schemaComponentMigrator({
    pool,
    component: users,
  }).migrate({ dryRun: 'transactional' });

  assert.strictEqual(result.applied.length, 2);
  assert.strictEqual(await tableExists(pool.execute, 'users'), false);
  assert.strictEqual(await tableExists(pool.execute, 'dmb_migrations'), false);

  await schemaComponentMigrator({ pool, component: users }).migrate();
  assert.strictEqual(await tableExists(pool.execute, 'users'), true);
});

it('leaves nothing behind when a later migration fails', async () => {
  await assert.rejects(
    runSQLMigrations(pool, [
      sqlMigration('first', [SQL`CREATE TABLE first (id INTEGER)`]),
      sqlMigration('second', [SQL`CREATE TABLE first (id INTEGER)`]),
    ]),
    (error) => DumboError.isInstanceOf(error),
  );

  assert.strictEqual(await tableExists(pool.execute, 'first'), false);
  assert.strictEqual(await tableExists(pool.execute, 'dmb_migrations'), false);
});

it('renames a table and an index', async () => {
  const people = table('people', { columns: { name: column('name', Text) } });
  await schemaComponentMigrator({ pool, component: people }).migrate();
  await pool.execute.command(SQL`INSERT INTO people VALUES ('Ann')`);

  const customers = people.rename('customers');
  await schemaComponentMigrator({ pool, component: customers }).migrate();
  assert.deepStrictEqual(
    (await pool.execute.query(SQL`SELECT name FROM customers`)).rows,
    [{ name: 'Ann' }],
  );

  const byName = index('by_name', ['name']).withTableReference(
    customers.fullName,
  );
  await schemaComponentMigrator({ pool, component: byName }).migrate();
  await schemaComponentMigrator({
    pool,
    component: byName.rename('customers_by_name'),
  }).migrate();
  assert.deepStrictEqual(await indexNames(), ['customers_by_name']);
});

it('refuses a new auto-increment table under the old name of a renamed one', async () => {
  const people = () =>
    table('people', {
      columns: { id: column('id', AutoIncrement({ primaryKey: true })) },
    });
  await schemaComponentMigrator({ pool, component: people() }).migrate();
  await pool.execute.command(SQL`ALTER TABLE people RENAME TO customers`);

  await assert.rejects(
    pool.execute.batchCommand(
      people()
        .migrations()
        .flatMap(({ sqls }) => sqls),
    ),
    /already owned by "customers"/,
  );
});

it('one of two migrations running at once fails with SerializationError and passes when run again', async () => {
  const migrate = () =>
    schemaComponentMigrator({ pool, component: users }).migrate();

  await pool.withTransaction(async ({ execute }) => {
    await schemaComponentMigrator({
      pool,
      component: users,
      execute,
    }).migrate();

    await assert.rejects(migrate(), (error) =>
      DumboError.isInstanceOf(error, {
        errorType: SerializationError.ErrorType,
      }),
    );
  });

  assert.deepStrictEqual((await migrate()).applied, []);
});

it('refuses an index on a path inside JSON', async () => {
  const byCity = indexComponent({
    indexName: 'users_city',
    columnNames: ['profile'],
    isUnique: false,
    target: jsonPathIndexTarget('profile', ['city']),
  }).withTableReference(users.fullName);

  await assert.rejects(
    schemaComponentMigrator({ pool, component: byCity }).migrate(),
    /DuckDB cannot index values inside JSON/,
  );
});

it('refuses an auto-increment column outside a declared table', async () => {
  await assert.rejects(
    pool.execute.command(
      SQL`CREATE TABLE t (id ${AutoIncrement({ primaryKey: true })}, n ${Integer})`,
    ),
    /nextval/,
  );
});

const position = dumboSchema.sequence('position', {
  startWith: 100,
  incrementBy: 10,
});

const tableWithPosition = <const Name extends string>(name: Name) =>
  dumboSchema.table(name, {
    sequences: { position },
    columns: {
      position: dumboSchema.column('position', SQL.column.type.BigInteger, {
        default: position.nextValue,
      }),
    },
  });

it('numbers the rows of two tables from the sequence they share', async () => {
  const crm = dumboSchema.schema('crm', {
    messages: tableWithPosition('messages'),
    archive: tableWithPosition('archive'),
  });
  await schemaComponentMigrator({ pool, component: crm }).migrate();

  const insert = async (table: string) =>
    (
      await pool.execute.command<{ position: bigint }>(
        SQL`INSERT INTO crm.${SQL.identifier(table)} DEFAULT VALUES RETURNING position`,
      )
    ).rows[0]!.position;

  assert.strictEqual(await insert('messages'), 100n);
  assert.strictEqual(await insert('archive'), 110n);
  const { rows } = await pool.execute.query(
    SQL`SELECT ${position.withDatabaseSchemaName('crm').nextValue} AS next`,
  );
  assert.deepStrictEqual(rows, [{ next: 120n }]);

  const again = await schemaComponentMigrator({
    pool,
    component: crm,
  }).migrate();
  assert.deepStrictEqual(again.applied, []);
});
