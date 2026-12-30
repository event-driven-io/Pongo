import {
  InvalidOperationError,
  processSQL,
  processSQLToken,
  SQLIdentifier,
  SQLProcessor,
  SQLTableReference,
  type SQLCollation,
  type SQLCreateSchema,
  type SQLCreateSequence,
  type SQLNextValue,
  type SQLDropIndex,
  type SQLRenameIndex,
  type SQLImmutableTimestampFunctions,
  type SQLIndexReference,
  type SQLJSONDocumentIndexTarget,
  type SQLJSONField,
  type SQLJSONPathTarget,
  type SQLProcessorContext,
  type SQLRenameTable,
} from '../../../../../core';
import {
  sqliteIndexName,
  sqliteTableName,
} from '../../schema/sqlitePhysicalNames';
import { SQLiteJSON } from '../json';

const addIdentifier = (
  name: string,
  { builder, mapper, serializer }: SQLProcessorContext,
): void => {
  builder.addSQL(
    mapper.mapValue(SQLIdentifier.from(name), serializer) as string,
  );
};

export const SQLiteTableReferenceProcessor: SQLProcessor<SQLTableReference> =
  SQLProcessor({
    canHandle: 'SQL_TABLE_REFERENCE',
    handle: (token, context) => addIdentifier(sqliteTableName(token), context),
  });

export const SQLiteRenameTableProcessor: SQLProcessor<SQLRenameTable> =
  SQLProcessor({
    canHandle: 'SQL_RENAME_TABLE',
    handle: (token, context) => {
      const { table, newTableName } = token;

      context.builder.addSQL('ALTER TABLE ');
      processSQLToken(table, context);
      context.builder.addSQL(' RENAME TO ');
      processSQLToken(
        SQLTableReference.from({
          databaseSchemaName: table.databaseSchemaName,
          tableName: newTableName,
        }),
        context,
      );
    },
  });

export const SQLiteIndexReferenceProcessor: SQLProcessor<SQLIndexReference> =
  SQLProcessor({
    canHandle: 'SQL_INDEX_REFERENCE',
    handle: (token, context) => addIdentifier(sqliteIndexName(token), context),
  });

export const SQLiteDropIndexProcessor: SQLProcessor<SQLDropIndex> =
  SQLProcessor({
    canHandle: 'SQL_DROP_INDEX',
    handle: (token, context) => {
      context.builder.addSQL('DROP INDEX IF EXISTS ');
      processSQLToken(token.index, context);
    },
  });

// SQLite has no ALTER INDEX; the index is created again under its new name
export const SQLiteRenameIndexProcessor: SQLProcessor<SQLRenameIndex> =
  SQLProcessor({
    canHandle: 'SQL_RENAME_INDEX',
    handle: (token, context) => {
      context.builder.addSQL('DROP INDEX IF EXISTS ');
      processSQLToken(token.index, context);
    },
  });

export const SQLiteJSONDocumentIndexTargetProcessor: SQLProcessor<SQLJSONDocumentIndexTarget> =
  SQLProcessor({
    canHandle: 'SQL_JSON_DOCUMENT_INDEX_TARGET',
    handle: (token, context) => {
      context.builder.addSQL('(');
      addIdentifier(token.columnName, context);
      context.builder.addSQL(')');
    },
  });

const jsonFieldExpression = (
  addSource: () => void,
  { path, collation }: Omit<SQLJSONField, 'source' | 'sqlTokenType'>,
  context: SQLProcessorContext,
): void => {
  context.builder.addSQL('json_extract(');
  addSource();
  context.builder.addSQL(', ');
  SQLiteJSON.addReadPath(path, addSource, context);
  context.builder.addSQL(')');
  if (collation !== undefined && collation.collation !== 'binary') {
    context.builder.addSQL(' ');
    processSQLToken(collation, context);
  }
};

export const SQLiteJSONFieldProcessor: SQLProcessor<SQLJSONField> =
  SQLProcessor({
    canHandle: 'SQL_JSON_FIELD',
    handle: (token, context) =>
      jsonFieldExpression(
        () => processSQL(token.source, context),
        token,
        context,
      ),
  });

export const SQLiteJSONPathTargetProcessor: SQLProcessor<SQLJSONPathTarget> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PATH_TARGET',
    handle: (token, context) => {
      context.builder.addSQL('(');
      jsonFieldExpression(
        () => addIdentifier(token.columnName, context),
        token,
        context,
      );
      context.builder.addSQL(')');
    },
  });

export const SQLiteCollationProcessor: SQLProcessor<SQLCollation> =
  SQLProcessor({
    canHandle: 'SQL_COLLATION',
    handle: (token, context) => {
      if (token.collation !== 'binary')
        throw new InvalidOperationError(
          `SQLite supports only the binary collation, but "${token.locale}" was requested`,
        );
      context.builder.addSQL('COLLATE BINARY');
    },
  });

// SQLite has no schemas — a logical schema lives in the mapped table name
export const SQLiteCreateSchemaProcessor: SQLProcessor<SQLCreateSchema> =
  SQLProcessor({
    canHandle: 'SQL_CREATE_SCHEMA',
    handle: () => {},
  });

const refuseSequence = (): never => {
  throw new InvalidOperationError(
    'SQLite has no sequences. Use an AutoIncrement column to number the rows of a table',
  );
};

export const SQLiteCreateSequenceProcessor: SQLProcessor<SQLCreateSequence> =
  SQLProcessor({
    canHandle: 'SQL_CREATE_SEQUENCE',
    handle: refuseSequence,
  });

export const SQLiteNextValueProcessor: SQLProcessor<SQLNextValue> =
  SQLProcessor({
    canHandle: 'SQL_NEXT_VALUE',
    handle: refuseSequence,
  });

export const SQLiteImmutableTimestampFunctionsProcessor: SQLProcessor<SQLImmutableTimestampFunctions> =
  SQLProcessor({
    canHandle: 'SQL_IMMUTABLE_TIMESTAMP_FUNCTIONS',
    handle: () => {},
  });
