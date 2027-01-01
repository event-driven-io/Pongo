import {
  CreateTableProcessor,
  InvalidOperationError,
  processSQLToken,
  qualifiedName,
  SQL,
  SQLColumnToken,
  SQLCreateTable,
  SQLProcessor,
  type SQLJSONDocumentIndexTarget,
  type SQLJSONPathTarget,
} from '../../../../core';
import { sequenceColumnType } from './columnProcessors';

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

      CreateTableProcessor.handle(
        SQLCreateTable.from({ table, columns: tableColumns }),
        context,
      );

      for (const sequence of sequences) {
        builder.addSQL(`; ALTER SEQUENCE ${sequence} OWNED BY `);
        processSQLToken(table, context);
      }
    },
  });

const isPrimaryKey = (type: SQLColumnToken['type']): boolean =>
  typeof type !== 'string' && 'primaryKey' in type && type.primaryKey === true;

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
