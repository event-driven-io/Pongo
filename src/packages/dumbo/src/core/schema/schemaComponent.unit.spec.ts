import assert from 'node:assert';
import { describe, expectTypeOf, it } from 'vitest';
import { DefaultDatabaseSchemaName, SQL, SQLTableReference } from '../sql';
import {
  columnSchemaComponent,
  databaseComponent,
  databaseSchemaComponent,
  extensionComponent,
  indexComponent,
  isSchemaComponent,
  isTableComponent,
  schemaComponent,
  sqlMigration,
  tableComponent,
  type DatabaseComponent,
  type DatabaseSchemaComponent,
  type ExtensionComponent,
  type IndexComponent,
  type TableComponent,
} from './index';
import { dedupeMigrations } from './schemaComponent';

const migrationNames = (
  migrations: ReadonlyArray<{ name: string }>,
): string[] => migrations.map(({ name }) => name);

const extensionWith = (
  extensionName: string,
  migrations: ReturnType<typeof sqlMigration>[] = [],
): ExtensionComponent =>
  extensionComponent(extensionName, {
    migrations: () => migrations,
  });

const migrationBundleType = 'migrationBundle' as const;

describe('collapsing repeated migrations', () => {
  it('collapses one migration listed twice into a single run', () => {
    const migration = sqlMigration('shared:001', [SQL`SELECT 1`]);

    assert.deepStrictEqual(dedupeMigrations([migration, migration]), [
      migration,
    ]);
  });

  it('collapses two migrations declared apart with the same name and SQL', () => {
    assert.deepStrictEqual(
      dedupeMigrations([
        sqlMigration('same:001', [SQL`SELECT 1`]),
        sqlMigration('same:001', [SQL`SELECT 1`]),
      ]),
      [sqlMigration('same:001', [SQL`SELECT 1`])],
    );
  });

  it('collapses repeated migrations with the same name and SQL regardless of hash mismatch handling', () => {
    const first = sqlMigration('same:001', [SQL`SELECT 1`]);

    assert.deepStrictEqual(
      dedupeMigrations([
        first,
        sqlMigration('same:001', [SQL`SELECT 1`], {
          ignoreHashMismatch: true,
        }),
      ]),
      [first],
    );
  });

  it('rejects two different migrations that would share one ledger identity', () => {
    assert.throws(
      () =>
        dedupeMigrations([
          sqlMigration('duplicate:001', [SQL`SELECT 1`]),
          sqlMigration('duplicate:001', [SQL`SELECT 2`]),
        ]),
      {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message: /Duplicate migration name "duplicate:001"/,
      },
    );
  });

  it('applies a repeated migration in the order it was first declared', () => {
    assert.deepStrictEqual(
      migrationNames(
        dedupeMigrations([
          sqlMigration('same:001', [SQL`SELECT 1`]),
          sqlMigration('first:002', [SQL`SELECT 2`]),
          sqlMigration('second:003', [SQL`SELECT 3`]),
          sqlMigration('same:001', [SQL`SELECT 1`]),
        ]),
      ),
      ['same:001', 'first:002', 'second:003'],
    );
  });
});

describe('composing schema components', () => {
  it('identifies every component by its structural component type', () => {
    expectTypeOf<DatabaseComponent>().toHaveProperty('schemas');
    expectTypeOf<DatabaseSchemaComponent>().toHaveProperty('tables');
    expectTypeOf<TableComponent>().toHaveProperty('indexes');
    expectTypeOf<IndexComponent>().toHaveProperty('indexName');

    const database = databaseComponent({ databaseName: 'app' });
    const databaseSchema = databaseSchemaComponent({ schemaName: 'public' });
    const table = tableComponent({ tableName: 'users' });
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: false,
    });
    const column = columnSchemaComponent({
      columnName: 'email',
      type: 'TEXT',
    });
    const extension = extensionComponent('audit');

    assert.strictEqual(database.componentType, 'database');
    assert.strictEqual(databaseSchema.componentType, 'databaseSchema');
    assert.strictEqual(table.componentType, 'table');
    assert.strictEqual(index.componentType, 'index');
    assert.strictEqual(column.componentType, 'column');
    assert.strictEqual(extension.componentType, 'extension');
    assert.strictEqual(isSchemaComponent(database), true);
    assert.strictEqual(isSchemaComponent({ migrations: () => [] }), false);
    assert.strictEqual(isTableComponent(table), true);
    assert.strictEqual(isTableComponent(extension), false);
  });

  it('isSchemaComponent returns true for a component built by schemaComponent', () => {
    assert.strictEqual(isSchemaComponent(schemaComponent('x')), true);
  });

  it("isSchemaComponent returns false for an object that only has a component's fields", () => {
    assert.strictEqual(
      isSchemaComponent({
        componentType: 'x',
        kind: undefined,
        migrations: () => [],
      }),
      false,
    );
  });

  it('isSchemaComponent returns true for a spread copy of a component', () => {
    assert.strictEqual(isSchemaComponent({ ...schemaComponent('x') }), true);
  });

  it('runs a parent migration before child migrations in declaration order', () => {
    const crm = databaseSchemaComponent({
      schemaName: 'crm',
      tables: {
        users: tableComponent({
          tableName: 'users',
          columns: {
            email: columnSchemaComponent({ columnName: 'email', type: 'TEXT' }),
          },
        }),
        roles: tableComponent({
          tableName: 'roles',
          columns: {
            name: columnSchemaComponent({ columnName: 'name', type: 'TEXT' }),
          },
        }),
      },
    });

    assert.deepStrictEqual(migrationNames(crm.migrations()), [
      'schema:crm:create',
      'table:crm:users:create',
      'table:crm:roles:create',
    ]);
  });

  it('accesses declared children through typed record aliases', () => {
    const users = tableComponent({ tableName: 'users' });
    const schema = databaseSchemaComponent({
      schemaName: 'public',
      tables: { users },
    });

    expectTypeOf(schema.tables.users).toEqualTypeOf(users);
    assert.strictEqual(schema.tables.users.tableName, 'users');
    assert.deepStrictEqual(Object.keys(schema.tables), ['users']);
    assert.strictEqual(Object.getPrototypeOf(schema.tables), null);
  });

  it('accepts domain aliases that overlap collection and object API names', () => {
    const entries = tableComponent({ tableName: 'entries' });
    const get = tableComponent({ tableName: 'get' });
    const size = tableComponent({ tableName: 'size' });
    const constructor = tableComponent({ tableName: 'constructor' });
    const schema = databaseSchemaComponent({
      schemaName: 'public',
      tables: { entries, get, size, constructor },
    });

    assert.strictEqual(schema.tables.entries.tableName, entries.tableName);
    assert.strictEqual(schema.tables.get.tableName, get.tableName);
    assert.strictEqual(schema.tables.size.tableName, size.tableName);
    assert.strictEqual(
      schema.tables.constructor.tableName,
      constructor.tableName,
    );
  });

  it('keeps a composed declaration read-only after construction', () => {
    const users = tableComponent({
      tableName: 'users',
      columns: {
        email: columnSchemaComponent({ columnName: 'email', type: 'TEXT' }),
      },
    });
    const crm = databaseSchemaComponent({
      schemaName: 'crm',
      tables: { users },
    });

    assert.strictEqual('addComponent' in crm, false);
    assert.strictEqual('addMigration' in crm, false);
    assert.deepStrictEqual(migrationNames(crm.migrations()), [
      'schema:crm:create',
      'table:crm:users:create',
    ]);
    assert.deepStrictEqual(crm.migrations(), crm.migrations());
  });

  it('keeps each ownership record immutable after composition', () => {
    const email = columnSchemaComponent({
      columnName: 'email',
      type: 'varchar',
    });
    const emailIndex = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: true,
    });
    const users = tableComponent({
      tableName: 'users',
      columns: { email },
      indexes: { emailLookup: emailIndex },
    });
    const publicSchema = databaseSchemaComponent({
      schemaName: 'public',
      tables: { users },
      extensions: {},
    });
    const database = databaseComponent({
      databaseName: 'app',
      schemas: { public: publicSchema },
      extensions: {},
    });

    assert.strictEqual(Object.isFrozen(database.schemas), true);
    assert.strictEqual(Object.isFrozen(database.extensions), true);
    assert.strictEqual(Object.isFrozen(publicSchema.tables), true);
    assert.strictEqual(Object.isFrozen(publicSchema.extensions), true);
    assert.strictEqual(Object.isFrozen(users.columns), true);
    assert.strictEqual(Object.isFrozen(users.indexes), true);
  });
});

describe('exposing a component as a plain frozen value', () => {
  it('returns exactly what its declaration returned when it has no children', () => {
    const first = sqlMigration('email:001', [SQL`SELECT 1`]);
    const second = sqlMigration('email:002', [SQL`SELECT 2`]);
    const email = columnSchemaComponent({
      columnName: 'email',
      type: 'TEXT',
      migrations: () => [first, second],
    });

    assert.deepStrictEqual(email.migrations(), [first, second]);
  });

  it('uses a custom schema migration while still migrating its tables', () => {
    const own = sqlMigration('crm:001', [SQL`SELECT 0`]);
    const crm = databaseSchemaComponent({
      schemaName: 'crm',
      tables: {
        users: tableComponent({
          tableName: 'users',
          columns: {
            email: columnSchemaComponent({ columnName: 'email', type: 'TEXT' }),
          },
        }),
      },
      migrations: () => [own],
    });

    assert.deepStrictEqual(migrationNames(crm.migrations()), [
      own.name,
      'table:crm:users:create',
    ]);
  });

  it('composes migrations transitively through a three-level tree', () => {
    const columnMigration = sqlMigration('email:backfill', [SQL`SELECT 1`]);
    const email = columnSchemaComponent({
      columnName: 'email',
      type: 'TEXT',
      migrations: () => [columnMigration],
    });
    const users = tableComponent({
      tableName: 'users',
      columns: { email },
    });
    const crm = databaseSchemaComponent({
      schemaName: 'crm',
      tables: { users },
    });

    assert.deepStrictEqual(migrationNames(users.migrations()), [
      'table:users:create',
      columnMigration.name,
    ]);
    assert.deepStrictEqual(migrationNames(crm.migrations()), [
      'schema:crm:create',
      'table:crm:users:create',
      columnMigration.name,
    ]);
  });

  it('exposes a component as a plain value that a spread copy keeps whole', () => {
    const migration = sqlMigration('root:001', [SQL`SELECT 1`]);
    const root = extensionWith('root', [migration]);

    assert.deepStrictEqual(Object.getOwnPropertyNames(root), Object.keys(root));
    assert.deepStrictEqual(Object.getOwnPropertySymbols(root), [
      Symbol.for('@event-driven-io/typeId'),
    ]);

    const copy = { ...root };
    assert.strictEqual(copy.componentType, 'extension');
    assert.deepStrictEqual(copy.migrations(), root.migrations());
    assert.deepStrictEqual(copy.migrations(), [migration]);
  });

  it('exposes migrations as a method and never as an accessor', () => {
    const component = extensionWith('root', [
      sqlMigration('root:001', [SQL`SELECT 1`]),
    ]);

    assert.strictEqual(typeof component.migrations, 'function');

    for (const key of [
      ...Object.getOwnPropertyNames(component),
      ...Object.getOwnPropertySymbols(component),
    ]) {
      const descriptor = Object.getOwnPropertyDescriptor(component, key)!;
      assert.strictEqual(
        typeof descriptor.get,
        'undefined',
        `${String(key)} is a getter`,
      );
      assert.strictEqual(
        typeof descriptor.set,
        'undefined',
        `${String(key)} is a setter`,
      );
    }
  });
});

describe('grouping components that migrate as one unit', () => {
  it('marks a group with the component type it was declared with', () => {
    const group = schemaComponent(migrationBundleType);

    assert.strictEqual(group.componentType, migrationBundleType);
    assert.strictEqual(group.kind, undefined);
    assert.deepStrictEqual(Object.getOwnPropertyNames(group), [
      'componentType',
      'kind',
      'migrations',
    ]);
    assert.deepStrictEqual(group.migrations(), []);
  });

  it('migrates the components it groups in declaration order', () => {
    const users = tableComponent({
      tableName: 'users',
      columns: {
        email: columnSchemaComponent({ columnName: 'email', type: 'TEXT' }),
      },
    });
    const roles = tableComponent({
      tableName: 'roles',
      columns: {
        name: columnSchemaComponent({ columnName: 'name', type: 'TEXT' }),
      },
    });
    const group = schemaComponent(migrationBundleType, {
      components: [users, roles],
    });

    assert.deepStrictEqual(migrationNames(group.migrations()), [
      'table:users:create',
      'table:roles:create',
    ]);
  });

  it('runs its own migration before the components it groups', () => {
    const own = sqlMigration('group:001', [SQL`SELECT 1`]);
    const users = tableComponent({
      tableName: 'users',
      columns: {
        email: columnSchemaComponent({ columnName: 'email', type: 'TEXT' }),
      },
    });
    const group = schemaComponent(migrationBundleType, {
      migrations: () => [own],
      components: [users],
    });

    assert.deepStrictEqual(migrationNames(group.migrations()), [
      own.name,
      'table:users:create',
    ]);
  });
});

describe('preserving component specialization kinds', () => {
  it('retains kinds through component transformations', () => {
    const column = columnSchemaComponent({
      columnName: 'payload',
      type: 'TEXT',
      kind: 'json_payload',
    });
    const index = indexComponent({
      indexName: 'messages_payload_idx',
      columnNames: ['payload'],
      isUnique: false,
      kind: 'search_index',
    });
    const table = tableComponent({
      tableName: 'messages',
      kind: 'outbox',
    });
    const schema = databaseSchemaComponent({
      schemaName: 'messaging',
      kind: 'message_schema',
    });
    const extension = extensionComponent('outbox', {
      kind: 'messaging_extension',
      tables: { messages: table },
    });
    const database = databaseComponent({
      databaseName: 'app',
      kind: 'application_database',
    });

    assert.strictEqual(column.kind, 'json_payload');
    assert.strictEqual(
      index.withTableReference(
        SQLTableReference.from({
          databaseSchemaName: DefaultDatabaseSchemaName,
          tableName: 'messages',
        }),
      ).kind,
      'search_index',
    );
    assert.strictEqual(table.withTableName('pending_messages').kind, 'outbox');
    assert.strictEqual(
      table.withDatabaseSchemaName('messaging').kind,
      'outbox',
    );
    assert.strictEqual(table.rename('sent_messages').kind, 'outbox');
    assert.strictEqual(
      schema.withTable({ messages: table }).kind,
      'message_schema',
    );
    assert.strictEqual(
      extension.withDatabaseSchemaName('messaging').kind,
      'messaging_extension',
    );
    assert.strictEqual(
      database.withDefaultSchemaName('public').kind,
      'application_database',
    );
    assert.strictEqual(
      database.withSchema({ messaging: schema }).kind,
      'application_database',
    );
    assert.strictEqual(
      database.withTable({ messages: table }).kind,
      'application_database',
    );
    assert.strictEqual(
      database.withTable({ messages: table }, 'messaging').kind,
      'application_database',
    );
  });
});

describe('grouping components in extensions', () => {
  it('exposes tables and schemas as frozen records', () => {
    const eventStoreSchema = databaseSchemaComponent({
      schemaName: 'event_store',
      tables: {
        events: tableComponent({ tableName: 'events' }),
      },
    });
    const auditLog = tableComponent({ tableName: 'audit_log' });
    const eventStore = extensionComponent('event-store', {
      schemas: { event_store: eventStoreSchema },
    });
    const audit = extensionComponent('audit', {
      tables: { auditLog },
    });

    assert.strictEqual(eventStore.schemas.event_store, eventStoreSchema);
    assert.deepStrictEqual(Object.keys(eventStore.tables), []);
    assert.strictEqual(audit.tables.auditLog, auditLog);
    assert.deepStrictEqual(Object.keys(audit.schemas), []);
    assert.strictEqual(Object.isFrozen(eventStore.schemas), true);
    assert.strictEqual(Object.isFrozen(eventStore.tables), true);
    assert.strictEqual(Object.isFrozen(audit.schemas), true);
    assert.strictEqual(Object.isFrozen(audit.tables), true);
    assert.strictEqual('extensions' in eventStore, false);
  });

  it('attaches an extension to a schema and lists its tables among the schema tables', () => {
    const migration = sqlMigration('audit_log:001', [SQL`SELECT 1`]);
    const internalTable = tableComponent({
      tableName: 'audit_log',
      migrations: () => [migration],
    });
    const audit = extensionComponent('audit', {
      tables: { internalTable },
    });
    const schema = databaseSchemaComponent({
      schemaName: 'public',
      extensions: { audit },
    });

    assert.deepStrictEqual(Object.keys(schema.tables), ['internalTable']);
    assert.deepStrictEqual(migrationNames(schema.migrations()), [
      'schema:public:create',
      migration.name,
    ]);
    assert.strictEqual(schema.extensions.audit.extensionName, 'audit');
    assert.strictEqual(
      schema.extensions.audit.tables.internalTable.tableName,
      internalTable.tableName,
    );
  });

  it('places an extension table in the schema it is attached to', () => {
    const messages = tableComponent({
      tableName: 'messages',
      columns: {
        id: columnSchemaComponent({ columnName: 'id', type: 'TEXT' }),
      },
    });
    const outbox = extensionComponent('outbox', { tables: { messages } });
    const declared = databaseSchemaComponent({
      schemaName: 'emt',
      tables: { messages },
    });
    const extended = databaseSchemaComponent({
      schemaName: 'emt',
      extensions: { outbox },
    });

    assert.deepStrictEqual(migrationNames(extended.migrations()), [
      'schema:emt:create',
      'table:emt:messages:create',
    ]);
    assert.deepStrictEqual(
      migrationNames(extended.migrations()),
      migrationNames(declared.migrations()),
    );
  });

  it('applies an extension placed under two aliases only once', () => {
    const migration = sqlMigration('users:001', [SQL`SELECT 1`]);
    const shared = extensionComponent('shared', {
      migrations: () => [migration],
    });
    const database = databaseComponent({
      databaseName: 'app',
      extensions: { shared, sharedAgain: shared },
    });

    assert.deepStrictEqual(database.migrations(), [migration]);
  });

  it('composes two extensions listed side by side in declaration order', () => {
    const first = sqlMigration('first:001', [SQL`SELECT 1`]);
    const second = sqlMigration('second:001', [SQL`SELECT 2`]);
    const schema = databaseSchemaComponent({
      schemaName: 'crm',
      extensions: {
        outbox: extensionWith('outbox', [first]),
        audit: extensionWith('audit', [second]),
      },
    });

    assert.deepStrictEqual(migrationNames(schema.migrations()), [
      'schema:crm:create',
      first.name,
      second.name,
    ]);
  });

  it('attaches a neutral extension to both a schema and a database', () => {
    const migration = sqlMigration('telemetry:001', [SQL`SELECT 1`]);
    const telemetry = extensionWith('telemetry', [migration]);
    const schema = databaseSchemaComponent({
      schemaName: 'crm',
      extensions: { telemetry },
    });
    const database = databaseComponent({
      databaseName: 'app',
      extensions: { telemetry },
    });

    assert.deepStrictEqual(migrationNames(schema.migrations()), [
      'schema:crm:create',
      migration.name,
    ]);
    assert.deepStrictEqual(database.migrations(), [migration]);
  });

  it('distinguishes an extension from a table without inspecting names', () => {
    const extension = extensionWith('audit');
    const table = tableComponent({ tableName: 'audit_log' });

    assert.strictEqual(extension.componentType, 'extension');
    assert.strictEqual(table.componentType, 'table');
    assert.notStrictEqual(table.componentType, extension.componentType);
  });

  it('accepts the same direct extension-map shape on databases and schemas', () => {
    const eventStore = extensionWith('event-store');
    const audit = extensionWith('audit');
    const schema = databaseSchemaComponent({
      schemaName: 'crm',
      extensions: { audit },
    });
    const database = databaseComponent({
      databaseName: 'app',
      schemas: { crm: schema },
      extensions: { eventStore },
    });

    assert.strictEqual(
      database.extensions.eventStore.extensionName,
      'event-store',
    );
    assert.strictEqual(
      database.schemas.crm.extensions.audit.extensionName,
      'audit',
    );
  });

  it('runs schema extensions before database extensions in structural order', () => {
    const tableMigration = sqlMigration('table:001', [SQL`SELECT 1`]);
    const schemaExtensionMigration = sqlMigration('schema-extension:001', [
      SQL`SELECT 2`,
    ]);
    const databaseExtensionMigration = sqlMigration('database-extension:001', [
      SQL`SELECT 3`,
    ]);
    const audit = extensionWith('audit', [schemaExtensionMigration]);
    const eventStore = extensionWith('event-store', [
      databaseExtensionMigration,
    ]);
    const database = databaseComponent({
      databaseName: 'app',
      schemas: {
        crm: databaseSchemaComponent({
          schemaName: 'crm',
          tables: {
            users: tableComponent({
              tableName: 'users',
              migrations: () => [tableMigration],
            }),
          },
          extensions: { audit },
        }),
      },
      extensions: { eventStore },
    });

    assert.deepStrictEqual(migrationNames(database.migrations()), [
      'schema:crm:create',
      tableMigration.name,
      schemaExtensionMigration.name,
      databaseExtensionMigration.name,
    ]);
  });

  it('runs extension migrations before a contributed custom schema migration', () => {
    const own = sqlMigration('event-store:001', [SQL`SELECT 1`]);
    const schemaMigration = sqlMigration('messages:002', [SQL`SELECT 2`]);
    const eventStore = extensionComponent('event-store', {
      schemas: {
        event_store: databaseSchemaComponent({
          schemaName: 'event_store',
          migrations: () => [schemaMigration],
        }),
      },
      migrations: () => [own],
    });

    assert.deepStrictEqual(migrationNames(eventStore.migrations()), [
      own.name,
      schemaMigration.name,
    ]);
  });

  it('runs extension migrations before contributed table migrations', () => {
    const own = sqlMigration('outbox:001', [SQL`SELECT 1`]);
    const tableMigration = sqlMigration('messages:002', [SQL`SELECT 2`]);
    const outbox = extensionComponent('outbox', {
      tables: {
        messages: tableComponent({
          tableName: 'messages',
          migrations: () => [tableMigration],
        }),
      },
      migrations: () => [own],
    });

    assert.deepStrictEqual(migrationNames(outbox.migrations()), [
      own.name,
      tableMigration.name,
    ]);
  });

  it('keeps extension schema paths when attached to a database', () => {
    const eventStore = extensionComponent('event-store', {
      schemas: {
        default: databaseSchemaComponent({
          schemaName: DefaultDatabaseSchemaName,
          tables: {
            messages: tableComponent({
              tableName: 'messages',
              kind: 'event_store',
              columns: {
                id: columnSchemaComponent({
                  columnName: 'id',
                  type: 'TEXT',
                }),
              },
            }),
          },
        }),
        readmodels: databaseSchemaComponent({
          schemaName: 'readmodels',
          tables: {
            users: tableComponent({
              tableName: 'users',
              columns: {
                id: columnSchemaComponent({
                  columnName: 'id',
                  type: 'TEXT',
                }),
              },
            }),
          },
        }),
      },
    });
    const database = databaseComponent({ extensions: { eventStore } });

    assert.deepStrictEqual(migrationNames(database.migrations()), [
      'table:event_store:messages:create',
      'schema:readmodels:create',
      'table:readmodels:users:create',
    ]);
  });

  it('rejects a schema extension attached to a database schema', () => {
    const audit = extensionComponent('audit', {
      schemas: {
        audit: databaseSchemaComponent({ schemaName: 'audit' }),
      },
    });
    const publicAudit = extensionComponent('public-audit', {
      schemas: {
        public: databaseSchemaComponent({ schemaName: 'public' }),
      },
    });

    assert.throws(
      () =>
        databaseSchemaComponent({
          schemaName: 'public',
          extensions: { audit },
        }),
      {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message: /Extension "audit".*schema "audit".*schema "public"/,
      },
    );
    assert.throws(
      () =>
        databaseSchemaComponent({
          schemaName: 'public',
          extensions: { publicAudit },
        }),
      {
        errorType: 'InvalidOperationError',
        errorCode: 400,
        message: /Extension "public-audit".*schema "public".*schema "public"/,
      },
    );
  });

  it('renders the SQL name of an extension schema stored under a different record key', () => {
    const extension = extensionComponent('audit', {
      schemas: {
        public: databaseSchemaComponent({ schemaName: 'audit' }),
      },
    });

    assert.strictEqual(extension.schemas.public.schemaName, 'audit');
    assert.deepStrictEqual(migrationNames(extension.migrations()), [
      'schema:audit:create',
    ]);
  });

  it('places a table extension attached to a database in its default schema', () => {
    const audit = extensionComponent('audit', {
      tables: {
        auditLog: tableComponent({
          tableName: 'audit_log',
          columns: {
            message: columnSchemaComponent({
              columnName: 'message',
              type: 'TEXT',
            }),
          },
        }),
      },
    });
    const database = databaseComponent({
      databaseName: 'app',
      extensions: { audit },
    });

    assert.strictEqual(database.defaultSchema.extensions.audit, audit);
    assert.deepStrictEqual(migrationNames(database.migrations()), [
      'table:audit_log:create',
    ]);
  });

  it('lists a schema contributed by an extension in the database schema map', () => {
    const readmodels = databaseSchemaComponent({ schemaName: 'readmodels' });
    const eventStore = extensionComponent('event-store', {
      schemas: { readmodels },
    });
    const database = databaseComponent({
      schemas: {
        crm: databaseSchemaComponent({ schemaName: 'crm' }),
      },
      extensions: { eventStore },
    });

    assert.deepStrictEqual(Object.keys(database.schemas), [
      DefaultDatabaseSchemaName,
      'readmodels',
      'crm',
    ]);
    assert.strictEqual(database.schemas.readmodels, readmodels);
    assert.strictEqual(
      database.extensions.eventStore.schemas.readmodels,
      readmodels,
    );
    assert.deepStrictEqual(migrationNames(database.migrations()), [
      'schema:crm:create',
      'schema:readmodels:create',
    ]);
  });

  it('behaves the same when migrated directly or from a database root', () => {
    const migration = sqlMigration('audit:001', [SQL`SELECT 1`]);
    const audit = extensionComponent('audit', {
      migrations: () => [migration],
    });
    const database = databaseComponent({
      databaseName: 'app',
      extensions: { audit },
    });

    assert.deepStrictEqual(audit.migrations(), [migration]);
    assert.deepStrictEqual(database.migrations(), audit.migrations());
  });
});

describe('placing reusable declarations in the database hierarchy', () => {
  it('places a schema in a database without changing the schema declaration', () => {
    const crm = databaseSchemaComponent({ schemaName: 'crm' });
    const database = databaseComponent({
      databaseName: 'app',
      schemas: { crm },
    });

    assert.strictEqual(database.schemas.crm, crm);
    assert.deepStrictEqual(database.migrations(), crm.migrations());
    assert.strictEqual(database.schemas.crm.schemaName, 'crm');
  });

  it('keeps a default schema under its typed database record key', () => {
    const users = tableComponent({ tableName: 'users' });
    const reusable = databaseSchemaComponent({
      schemaName: DefaultDatabaseSchemaName,
      tables: { users },
    });
    const database = databaseComponent({
      databaseName: 'app',
      schemas: { public: reusable },
    });

    assert.strictEqual(reusable.schemaName, DefaultDatabaseSchemaName);
    assert.strictEqual(database.schemas.public, reusable);
    assert.deepStrictEqual(database.migrations(), reusable.migrations());
    assert.strictEqual(
      database.schemas.public.schemaName,
      DefaultDatabaseSchemaName,
    );
    assert.strictEqual(database.schemas.public.tables.users.tableName, 'users');
  });

  it('places a declared index in the table containing it', () => {
    const index = indexComponent({
      indexName: 'users_email_idx',
      columnNames: ['email'],
      isUnique: false,
    });
    const users = tableComponent({
      tableName: 'users',
      indexes: { email: index },
    });
    const schema = databaseSchemaComponent({
      schemaName: 'crm',
      tables: { users },
    });
    const contextualIndex = schema.tables.users.indexes.email;

    assert.strictEqual(contextualIndex.indexName, index.indexName);
    assert.deepStrictEqual(
      contextualIndex.tableReference,
      schema.tables.users.fullName,
    );
    assert.deepStrictEqual(
      schema.migrations().map(({ name }) => name),
      ['schema:crm:create', 'index:crm:users:users_email_idx:create'],
    );
  });

  it('types a column as not nullable exactly when it is declared so', () => {
    const id = columnSchemaComponent({
      columnName: 'id',
      type: 'TEXT',
      primaryKey: true,
    });
    const email = columnSchemaComponent({
      columnName: 'email',
      type: 'TEXT',
      notNull: true,
    });
    const name = columnSchemaComponent({ columnName: 'name', type: 'TEXT' });

    expectTypeOf(id.notNull).toEqualTypeOf<true>();
    expectTypeOf(email.notNull).toEqualTypeOf<true>();
    expectTypeOf(name.notNull).toEqualTypeOf<false | undefined>();
    expectTypeOf(id.columnName).toEqualTypeOf<'id'>();
    expectTypeOf(name.columnName).toEqualTypeOf<'name'>();

    assert.strictEqual(id.primaryKey, true);
    assert.strictEqual(email.notNull, true);
    assert.strictEqual(name.notNull, undefined);
  });

  it('gives a column no way to reach the table it belongs to', () => {
    const email = columnSchemaComponent({
      columnName: 'email',
      type: 'TEXT',
    });

    assert.strictEqual('table' in email, false);
  });

  it('renders the SQL name of a schema stored under a different record key', () => {
    const audit = databaseSchemaComponent({ schemaName: 'audit' });

    const database = databaseComponent({
      databaseName: 'app',
      schemas: { public: audit },
    });

    assert.strictEqual(database.schemas.public, audit);
    assert.strictEqual(database.findSchema('audit'), audit);
    assert.deepStrictEqual(migrationNames(database.migrations()), [
      'schema:audit:create',
    ]);
  });

  it('reuses one table declaration in two independent schemas', () => {
    const users = tableComponent({
      tableName: 'users',
      columns: {
        email: columnSchemaComponent({ columnName: 'email', type: 'TEXT' }),
      },
    });
    const publicSchema = databaseSchemaComponent({
      schemaName: 'public',
      tables: { users },
    });
    const auditSchema = databaseSchemaComponent({
      schemaName: 'audit',
      tables: { users },
    });

    assert.strictEqual(publicSchema.tables.users.tableName, 'users');
    assert.strictEqual(auditSchema.tables.users.tableName, 'users');
    assert.deepStrictEqual(
      publicSchema.migrations().map(({ name }) => name),
      ['schema:public:create', 'table:public:users:create'],
    );
    assert.deepStrictEqual(
      auditSchema.migrations().map(({ name }) => name),
      ['schema:audit:create', 'table:audit:users:create'],
    );
  });
});

describe('validating a composed database', () => {
  it('reaches a database schema contributed by an extension through it', () => {
    const migration = sqlMigration('audit_log:001', [SQL`SELECT 1`]);
    const auditLog = tableComponent({
      tableName: 'audit_log',
      migrations: () => [migration],
    });
    const auditSchema = databaseSchemaComponent({
      schemaName: 'audit',
      tables: { auditLog },
    });
    const audit = extensionComponent('audit', {
      schemas: { audit: auditSchema },
    });
    const database = databaseComponent({
      databaseName: 'app',
      extensions: { audit },
    });

    assert.deepStrictEqual(migrationNames(database.migrations()), [
      'schema:audit:create',
      migration.name,
    ]);
    assert.strictEqual(database.extensions.audit.extensionName, 'audit');
    assert.strictEqual(database.extensions.audit.schemas.audit, auditSchema);
    assert.deepStrictEqual(Object.keys(database.schemas), [
      DefaultDatabaseSchemaName,
      'audit',
    ]);
  });
});
