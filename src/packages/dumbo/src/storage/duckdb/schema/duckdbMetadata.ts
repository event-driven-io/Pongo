import {
  dumboDatabaseMetadataRegistry,
  exists,
  SQL,
  type DatabaseMetadata,
  type SQLExecutor,
  type SQLQueryOptions,
  type SQLTimeouts,
} from '../../../core';

const tableExistsSQL = (
  tableName: string,
  databaseSchemaName: string | undefined,
): SQL =>
  SQL`
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_catalog = current_database()
      AND table_schema = ${databaseSchemaName === undefined ? SQL.plain('current_schema()') : databaseSchemaName}
      AND table_name = ${tableName}
  ) AS "exists"
  `;

export const tableExists = (
  execute: SQLExecutor,
  tableName: string,
  options?: {
    databaseSchemaName?: string | undefined;
  } & SQLQueryOptions<SQLTimeouts>,
): Promise<boolean> =>
  exists(
    execute.query(
      tableExistsSQL(tableName, options?.databaseSchemaName),
      options,
    ),
  );

export const duckdbMetadata = {
  databaseType: 'DuckDB',
  defaultDatabaseName: 'memory',
  capabilities: {
    supportsSchemas: false,
    supportsFunctions: false,
    supportsMultipleDatabases: false,
    supportsTransactions: true,
  },
  tableExists,
} as const satisfies DatabaseMetadata<false, false, false, true>;

dumboDatabaseMetadataRegistry.register('DuckDB', duckdbMetadata);
