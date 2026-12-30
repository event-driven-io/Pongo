import {
  InvalidOperationError,
  isDefaultDatabaseSchema,
  processSQLToken,
  SQL,
  SQLColumnToken,
  SQLProcessor,
  type SQLCreateSchema,
  type SQLCreateTable,
  type SQLDropIndex,
  type SQLImmutableTimestampFunctions,
  type SQLIndexReference,
  type SQLJSONDocumentIndexTarget,
  type SQLJSONPathTarget,
  type SQLProcessorContext,
  type SQLRenameIndex,
  type SQLRenameTable,
  type SQLSequenceReference,
  type SQLTableReference,
} from '../../../../core';
import { sequenceColumnType } from './columnProcessors';

const qualifiedName = (
  databaseSchemaName: string,
  name: string,
  { mapper }: SQLProcessorContext,
): string =>
  isDefaultDatabaseSchema(databaseSchemaName)
    ? mapper.mapIdentifier(name)
    : `${mapper.mapIdentifier(databaseSchemaName)}.${mapper.mapIdentifier(name)}`;

export const DuckDBTableReferenceProcessor: SQLProcessor<SQLTableReference> =
  SQLProcessor({
    canHandle: 'SQL_TABLE_REFERENCE',
    handle: ({ databaseSchemaName, tableName }, context) => {
      context.builder.addSQL(
        qualifiedName(databaseSchemaName, tableName, context),
      );
    },
  });

export const DuckDBSequenceReferenceProcessor: SQLProcessor<SQLSequenceReference> =
  SQLProcessor({
    canHandle: 'SQL_SEQUENCE_REFERENCE',
    handle: ({ databaseSchemaName, sequenceName }, context) => {
      context.builder.addSQL(
        qualifiedName(databaseSchemaName, sequenceName, context),
      );
    },
  });

export const DuckDBCreateSchemaProcessor: SQLProcessor<SQLCreateSchema> =
  SQLProcessor({
    canHandle: 'SQL_CREATE_SCHEMA',
    handle: ({ databaseSchemaName }, { builder, mapper }) => {
      if (isDefaultDatabaseSchema(databaseSchemaName)) return;

      builder.addSQL(
        `CREATE SCHEMA IF NOT EXISTS ${mapper.mapIdentifier(databaseSchemaName)}`,
      );
    },
  });

export const DuckDBCreateTableProcessor: SQLProcessor<SQLCreateTable> =
  SQLProcessor({
    canHandle: 'SQL_CREATE_TABLE',
    handle: ({ table, columns }, context) => {
      const { builder } = context;
      const sequences: string[] = [];

      const tableColumns = columns.map((column) => {
        const type = sequenceColumnType(column.type);
        if (type === undefined) return column;

        const sequence = qualifiedName(
          table.databaseSchemaName,
          `${table.tableName}_${column.name}_seq`,
          context,
        );
        sequences.push(sequence);

        return SQLColumnToken.from({
          name: column.name,
          type,
          notNull: true,
          unique: column.unique === true,
          primaryKey: column.primaryKey === true || isPrimaryKey(column.type),
          default: SQL.plain(`nextval('${sequence.replaceAll("'", "''")}')`),
        });
      });

      for (const sequence of sequences)
        builder.addSQL(`CREATE SEQUENCE IF NOT EXISTS ${sequence}; `);

      builder.addSQL('CREATE TABLE IF NOT EXISTS ');
      processSQLToken(table, context);
      builder.addSQL(' (');
      tableColumns.forEach((column, index) => {
        if (index > 0) builder.addSQL(', ');
        processSQLToken(column, context);
      });
      builder.addSQL(')');

      for (const sequence of sequences) {
        builder.addSQL(`; ALTER SEQUENCE ${sequence} OWNED BY `);
        processSQLToken(table, context);
      }
    },
  });

const isPrimaryKey = (type: SQLColumnToken['type']): boolean =>
  typeof type !== 'string' && 'primaryKey' in type && type.primaryKey === true;

export const DuckDBRenameTableProcessor: SQLProcessor<SQLRenameTable> =
  SQLProcessor({
    canHandle: 'SQL_RENAME_TABLE',
    handle: ({ table, newTableName }, context) => {
      context.builder.addSQL('ALTER TABLE ');
      processSQLToken(table, context);
      context.builder.addSQL(
        ` RENAME TO ${context.mapper.mapIdentifier(newTableName)}`,
      );
    },
  });

export const DuckDBIndexReferenceProcessor: SQLProcessor<SQLIndexReference> =
  SQLProcessor({
    canHandle: 'SQL_INDEX_REFERENCE',
    handle: ({ indexName }, { builder, mapper }) => {
      builder.addSQL(mapper.mapIdentifier(indexName));
    },
  });

const dropIndex = (
  { databaseSchemaName, indexName }: SQLIndexReference,
  context: SQLProcessorContext,
): void => {
  context.builder.addSQL(
    `DROP INDEX IF EXISTS ${qualifiedName(databaseSchemaName, indexName, context)}`,
  );
};

export const DuckDBDropIndexProcessor: SQLProcessor<SQLDropIndex> =
  SQLProcessor({
    canHandle: 'SQL_DROP_INDEX',
    handle: ({ index }, context) => dropIndex(index, context),
  });

export const DuckDBRenameIndexProcessor: SQLProcessor<SQLRenameIndex> =
  SQLProcessor({
    canHandle: 'SQL_RENAME_INDEX',
    handle: ({ index }, context) => dropIndex(index, context),
  });

const refuseJSONIndex = (): never => {
  throw new InvalidOperationError(
    'DuckDB cannot index values inside JSON. Store the value in its own column and index that column',
  );
};

export const DuckDBJSONDocumentIndexTargetProcessor: SQLProcessor<SQLJSONDocumentIndexTarget> =
  SQLProcessor({
    canHandle: 'SQL_JSON_DOCUMENT_INDEX_TARGET',
    handle: refuseJSONIndex,
  });

export const DuckDBJSONPathTargetProcessor: SQLProcessor<SQLJSONPathTarget> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PATH_TARGET',
    handle: refuseJSONIndex,
  });

export const DuckDBImmutableTimestampFunctionsProcessor: SQLProcessor<SQLImmutableTimestampFunctions> =
  SQLProcessor({
    canHandle: 'SQL_IMMUTABLE_TIMESTAMP_FUNCTIONS',
    handle: () => {},
  });
