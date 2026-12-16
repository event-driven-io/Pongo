import { InvalidOperationError } from '../../../errors';
import {
  haveSameTableReference,
  SQL,
  SQLDropIndex,
  SQLIndexReference,
  SQLJSONDocumentIndexTarget,
  SQLJSONPathTarget,
  SQLRenameIndex,
  SQLTableReference,
  TimestampToken,
  TimestamptzToken,
} from '../../../sql';
import { migrationName, schemaSegments } from '../../migrators/migrationName';
import { immutableTimestampFunctionsMigration } from '../../migrators/systemMigrations';
import { schemaComponent, type SchemaComponent } from '../../schemaComponent';
import { sqlMigration, type SQLMigration } from '../../sqlMigration';
import type { IndexTarget } from './indexTarget';

const indexMigrationName = (
  identifier: Readonly<{
    databaseSchemaName: string | undefined;
    tableName: string;
    indexName: string;
  }>,
  kind: string | undefined,
): string =>
  migrationName(
    'index',
    kind,
    [
      ...schemaSegments(identifier.databaseSchemaName),
      identifier.tableName,
      identifier.indexName,
    ],
    'create',
  );

const indexRenameMigrationName = (
  identifier: Readonly<{
    databaseSchemaName: string | undefined;
    tableName: string;
    indexName: string;
  }>,
  renamedFrom: string,
  kind: string | undefined,
): string =>
  migrationName(
    'index',
    kind,
    [
      ...schemaSegments(identifier.databaseSchemaName),
      identifier.tableName,
      renamedFrom,
      identifier.indexName,
    ],
    'rename',
  );

export type IndexSQLContext = Readonly<{
  databaseSchemaName: string;
  tableName: string;
  indexName: string;
  tableReference: SQL;
  indexReference: SQL;
}>;

export type IndexComponent<
  IndexName extends string = string,
  ColumnNames extends readonly string[] = readonly string[],
  Kind extends string | undefined = undefined,
> = SchemaComponent<'index', Kind> &
  Readonly<{
    indexName: IndexName;
    indexTargetNames: ReadonlyArray<string>;
    columnNames: ColumnNames;
    isUnique: boolean;
    target?: IndexTarget | undefined;
    sql?: ((context: IndexSQLContext) => SQL) | undefined;
    tableReference: SQLTableReference | undefined;
    withTableReference: (
      tableReference: SQLTableReference,
    ) => IndexComponent<IndexName, ColumnNames, Kind>;
    rename: <const NewIndexName extends string>(
      indexName: NewIndexName,
    ) => IndexComponent<NewIndexName, ColumnNames, Kind>;
  }>;

export type AnyIndexComponent = IndexComponent<
  string,
  readonly string[],
  string | undefined
>;

export type IndexComponentOptions<
  IndexName extends string,
  ColumnNames extends readonly string[],
  Kind extends string | undefined = undefined,
> = Readonly<{
  indexName: IndexName;
  kind?: Kind | undefined;
  indexTargetNames?: ReadonlyArray<string> | undefined;
  columnNames: ColumnNames;
  isUnique: boolean;
  target?: IndexTarget | undefined;
  sql?: ((context: IndexSQLContext) => SQL) | undefined;
  tableReference?: SQLTableReference | undefined;
  dropIfExists?: boolean | undefined;
  renamedFrom?: string | undefined;
  migrations?:
    | ((indexReference: SQLIndexReference) => ReadonlyArray<SQLMigration>)
    | undefined;
}>;

type IndexIdentifier = Pick<
  SQLIndexReference,
  'databaseSchemaName' | 'tableName' | 'indexName'
>;

const indexTargetSQL = (
  index: Readonly<{
    columnNames: ReadonlyArray<string>;
    isUnique: boolean;
    target?: IndexTarget | undefined;
  }>,
): SQL => {
  const target = index.target;

  if (target?.targetType === 'jsonDocument')
    return SQL`${SQLJSONDocumentIndexTarget.from({
      columnName: target.columnName,
      isUnique: index.isUnique,
    })}`;

  if (target?.targetType === 'jsonPath')
    return SQL`${SQLJSONPathTarget.from({
      columnName: target.columnName,
      path:
        typeof target.path === 'string' ? target.path.split('.') : target.path,
      type: target.type,
      collation: target.collation,
    })}`;

  return SQL`(${SQL.merge(
    index.columnNames.map((columnName) => SQL`${SQL.identifier(columnName)}`),
    ', ',
  )})`;
};

export const createIndexSQL = (
  index: Readonly<{
    columnNames: ReadonlyArray<string>;
    isUnique: boolean;
    target?: IndexTarget | undefined;
    sql?: ((context: IndexSQLContext) => SQL) | undefined;
  }>,
  identifier: IndexIdentifier,
): SQL => {
  const tableReference = SQL`${SQLTableReference.from(identifier)}`;
  const indexReference = SQL`${SQLIndexReference.from(identifier)}`;

  if (index.sql !== undefined)
    return index.sql({ ...identifier, tableReference, indexReference });

  const target = indexTargetSQL(index);

  return index.isUnique
    ? SQL`CREATE UNIQUE INDEX IF NOT EXISTS ${indexReference} ON ${tableReference} ${target}`
    : SQL`CREATE INDEX IF NOT EXISTS ${indexReference} ON ${tableReference} ${target}`;
};

const generatedIndexMigrations = (
  identifier: IndexIdentifier,
  index: Readonly<{
    kind?: string | undefined;
    columnNames: ReadonlyArray<string>;
    isUnique: boolean;
    target?: IndexTarget | undefined;
    sql?: ((context: IndexSQLContext) => SQL) | undefined;
    dropIfExists?: boolean | undefined;
    renamedFrom?: string | undefined;
  }>,
): ReadonlyArray<SQLMigration> => [
  ...(usesTimestampType(index.target)
    ? [immutableTimestampFunctionsMigration()]
    : []),
  ...(index.renamedFrom !== undefined
    ? [
        sqlMigration(
          indexRenameMigrationName(identifier, index.renamedFrom, index.kind),
          [
            SQL`${SQLRenameIndex.from({
              index: SQLIndexReference.from({
                ...identifier,
                indexName: index.renamedFrom,
              }),
              newIndexName: identifier.indexName,
            })}`,
          ],
        ),
      ]
    : []),
  index.dropIfExists === true
    ? sqlMigration(
        indexMigrationName(identifier, index.kind),
        [
          SQL`${SQLDropIndex.from({ index: SQLIndexReference.from(identifier) })}`,
          createIndexSQL(index, identifier),
        ],
        { ignoreHashMismatch: true, reapplyOnHashMismatch: true },
      )
    : sqlMigration(indexMigrationName(identifier, index.kind), [
        createIndexSQL(index, identifier),
      ]),
];

const usesTimestampType = (target: IndexTarget | undefined): boolean =>
  target?.targetType === 'jsonPath' &&
  (TimestampToken.check(target.type) || TimestamptzToken.check(target.type));

export const indexComponent = <
  const IndexName extends string,
  const ColumnNames extends readonly string[],
  const Kind extends string | undefined = undefined,
>(
  options: IndexComponentOptions<IndexName, ColumnNames, Kind>,
): IndexComponent<IndexName, ColumnNames, Kind> => {
  const ownMigrations = () => {
    const tableReference = options.tableReference;
    if (tableReference === undefined)
      throw new InvalidOperationError(
        `Index "${options.indexName}" cannot be created outside a table. Declare it in the indexes of the table it belongs to`,
      );

    const identifier = {
      databaseSchemaName: tableReference.databaseSchemaName,
      tableName: tableReference.tableName,
      indexName: options.indexName,
    };

    if (options.migrations !== undefined)
      return options.migrations(SQLIndexReference.from(identifier));

    return generatedIndexMigrations(identifier, options);
  };

  const component: IndexComponent<IndexName, ColumnNames, Kind> = {
    ...schemaComponent('index', {
      kind: options.kind,
      migrations: ownMigrations,
    }),
    indexName: options.indexName,
    indexTargetNames: Object.freeze([
      ...(options.indexTargetNames ?? options.columnNames),
    ]),
    columnNames: Object.freeze([...options.columnNames]) as ColumnNames,
    isUnique: options.isUnique,
    target: options.target,
    sql: options.sql,
    tableReference: options.tableReference,
    withTableReference(tableReference: SQLTableReference) {
      if (
        options.tableReference !== undefined &&
        haveSameTableReference(options.tableReference, tableReference)
      )
        return this;

      return indexComponent({ ...options, tableReference });
    },
    rename<const NewIndexName extends string>(indexName: NewIndexName) {
      return indexComponent({
        ...options,
        indexName,
        renamedFrom: options.indexName,
      });
    },
  };

  return component;
};
