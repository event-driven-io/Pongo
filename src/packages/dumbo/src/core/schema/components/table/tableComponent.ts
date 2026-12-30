import {
  DefaultDatabaseSchemaName,
  SQL,
  SQLRenameTable,
  SQLTableReference,
} from '../../../sql';
import { migrationName, schemaSegments } from '../../migrators/migrationName';
import {
  isSchemaComponent,
  schemaComponent,
  schemaComponentMap,
  type SchemaComponent,
} from '../../schemaComponent';
import { sqlMigration, type SQLMigration } from '../../sqlMigration';
import type { AnyColumnSchemaComponent } from '../columns';
import type { TableRelationships } from '../relationships/relationshipTypes';
import type { SequenceComponent } from '../sequence';
import type { AnyIndexComponent } from '../tableIndex';
import { createTableSQL } from './createTableSQL';

const tableMigrationName = (
  identifier: Readonly<{
    databaseSchemaName: string | undefined;
    tableName: string;
  }>,
  kind: string | undefined,
): string =>
  migrationName(
    'table',
    kind,
    [...schemaSegments(identifier.databaseSchemaName), identifier.tableName],
    'create',
  );

const tableRenameMigrationName = (
  table: Readonly<{ fullName: SQLTableReference; kind: string | undefined }>,
  newName: string,
): string =>
  migrationName(
    'table',
    table.kind,
    [
      ...schemaSegments(table.fullName.databaseSchemaName),
      table.fullName.tableName,
      newName,
    ],
    'rename',
  );

const generatedTableMigrations = (
  table: Readonly<{
    fullName: SQLTableReference;
    kind?: string | undefined;
    columns: TableColumns;
    sequences: TableSequences;
    renamedFrom?: SQLTableReference | undefined;
  }>,
): ReadonlyArray<SQLMigration> => {
  if (table.renamedFrom !== undefined)
    return [
      sqlMigration(
        tableRenameMigrationName(
          { fullName: table.renamedFrom, kind: table.kind },
          table.fullName.tableName,
        ),
        [
          SQL`${SQLRenameTable.from({
            table: table.renamedFrom,
            newTableName: table.fullName.tableName,
          })}`,
        ],
      ),
    ];

  if (Object.keys(table.columns).length === 0) return [];

  return [
    sqlMigration(tableMigrationName(table.fullName, table.kind), [
      createTableSQL({
        columns: table.columns,
        fullName: table.fullName,
        sequences: table.sequences,
      }),
    ]),
  ];
};

export type TableColumns = Readonly<Record<string, AnyColumnSchemaComponent>>;
export type TableIndexes = Readonly<Record<string, AnyIndexComponent>>;
export type TableSequences = Readonly<Record<string, SequenceComponent>>;

export type TableComponent<
  Columns extends TableColumns = TableColumns,
  TableName extends string = string,
  Indexes extends TableIndexes = TableIndexes,
  Relationships extends TableRelationships<keyof Columns & string> =
    TableRelationships<keyof Columns & string>,
  Kind extends string | undefined = undefined,
> = SchemaComponent<'table', Kind> &
  Readonly<{
    tableName: TableName;
    fullName: SQLTableReference;
    columns: Columns;
    primaryKey: ReadonlyArray<Extract<keyof Columns, string>>;
    relationships: Relationships;
    indexes: Indexes;
    sequences: TableSequences;
    withDatabaseSchemaName: (
      databaseSchemaName: string,
    ) => TableComponent<Columns, TableName, Indexes, Relationships, Kind>;
    withTableName: <const NewTableName extends string>(
      tableName: NewTableName,
    ) => TableComponent<Columns, NewTableName, Indexes, Relationships, Kind>;
    rename: <const NewTableName extends string>(
      tableName: NewTableName,
    ) => TableComponent<Columns, NewTableName, Indexes, Relationships, Kind>;
  }>;

export type AnyTableComponent = TableComponent<
  TableColumns,
  string,
  TableIndexes,
  TableRelationships<string>,
  string | undefined
>;

export type InferTableComponentColumns<T extends AnyTableComponent> =
  T extends TableComponent<
    infer Columns,
    infer _TableName,
    infer _Indexes,
    infer _Relationships,
    infer _Kind
  >
    ? Columns
    : never;

export type InferTableComponentData<T extends AnyTableComponent> =
  T extends TableComponent<
    infer Columns,
    infer TableName,
    infer Indexes,
    infer Relationships,
    infer _Kind
  >
    ? {
        columns: Columns;
        tableName: TableName;
        indexes: Indexes;
        relationships: Relationships;
      }
    : never;

export type TableComponentOptions<
  Columns extends TableColumns,
  TableName extends string,
  Indexes extends TableIndexes,
  Relationships extends TableRelationships<keyof Columns & string>,
  Kind extends string | undefined = undefined,
> = Readonly<{
  tableName: TableName;
  databaseSchemaName?: string | undefined;
  kind?: Kind | undefined;
  columns?: Columns | undefined;
  primaryKey?: ReadonlyArray<Extract<keyof Columns, string>> | undefined;
  relationships?: Relationships | undefined;
  indexes?: Indexes | undefined;
  sequences?: TableSequences | undefined;
  migrations?:
    ((fullName: SQLTableReference) => ReadonlyArray<SQLMigration>) | undefined;
  renamedFrom?: SQLTableReference | undefined;
}>;

export const tableComponent = <
  const Columns extends TableColumns = TableColumns,
  const TableName extends string = string,
  const Indexes extends TableIndexes = TableIndexes,
  const Relationships extends TableRelationships<keyof Columns & string> =
    TableRelationships<keyof Columns & string>,
  const Kind extends string | undefined = undefined,
>(
  options: TableComponentOptions<
    Columns,
    TableName,
    Indexes,
    Relationships,
    Kind
  >,
): TableComponent<Columns, TableName, Indexes, Relationships, Kind> => {
  const columns = (options.columns ?? {}) as Columns;
  const fullName = SQLTableReference.from({
    databaseSchemaName: options.databaseSchemaName ?? DefaultDatabaseSchemaName,
    tableName: options.tableName,
  });
  const indexes = Object.fromEntries(
    Object.entries((options.indexes ?? {}) as Indexes).map(([key, index]) => [
      key,
      index.withTableReference(fullName),
    ]),
  ) as Indexes;
  const children = Object.freeze([
    ...Object.values(columns),
    ...Object.values(indexes),
  ]);
  const sequences: TableSequences = Object.fromEntries(
    Object.entries(options.sequences ?? {}).map(([key, sequence]) => [
      key,
      sequence.withDatabaseSchemaName(fullName.databaseSchemaName),
    ]),
  );
  const ownMigrations = () => [
    ...Object.values(sequences).flatMap((sequence) => sequence.migrations()),
    ...(options.migrations !== undefined
      ? options.migrations(fullName)
      : generatedTableMigrations({
          fullName,
          kind: options.kind,
          columns,
          sequences,
          renamedFrom: options.renamedFrom,
        })),
  ];

  const component: TableComponent<
    Columns,
    TableName,
    Indexes,
    Relationships,
    Kind
  > = {
    ...schemaComponent('table', {
      kind: options.kind,
      components: children,
      migrations: ownMigrations,
    }),
    tableName: options.tableName,
    fullName,
    primaryKey: Object.freeze([...(options.primaryKey ?? [])]),
    relationships: Object.freeze({
      ...(options.relationships ?? {}),
    }) as Relationships,
    columns: schemaComponentMap(columns),
    indexes: schemaComponentMap(indexes),
    sequences: schemaComponentMap(sequences),
    // spreading the receiver first keeps the properties outer factories
    // added to it, as Pongo does for its collection components
    withDatabaseSchemaName(databaseSchemaName: string) {
      if (fullName.databaseSchemaName === databaseSchemaName) return this;

      return {
        ...this,
        ...tableComponent({ ...options, databaseSchemaName }),
      };
    },
    rename<const NewTableName extends string>(tableName: NewTableName) {
      return {
        ...this,
        ...tableComponent<Columns, NewTableName, Indexes, Relationships, Kind>({
          ...options,
          tableName,
          renamedFrom: fullName,
        }),
      };
    },
    withTableName<const NewTableName extends string>(tableName: NewTableName) {
      return {
        ...this,
        ...tableComponent<Columns, NewTableName, Indexes, Relationships, Kind>({
          ...options,
          tableName,
        }),
      };
    },
  };

  return component;
};

export const isTableComponent = (
  component: unknown,
): component is AnyTableComponent =>
  isSchemaComponent(component) && component.componentType === 'table';
