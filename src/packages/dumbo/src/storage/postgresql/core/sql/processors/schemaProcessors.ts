import {
  CreateSchemaProcessor,
  DataError,
  IndexReferenceProcessor,
  InvalidOperationError,
  processSQL,
  processSQLToken,
  qualifiedName,
  RenameTableProcessor,
  SQLIdentifier,
  SQLProcessor,
  SQLToken,
  TableReferenceProcessor,
  type SQLCollation,
  type SQLCreateSchema,
  type SQLRenameIndex,
  type SQLImmutableTimestampFunctions,
  type SQLIndexReference,
  type SQLJSONDocumentIndexTarget,
  type SQLJSONField,
  type SQLJSONPathTarget,
  type SQLProcessorContext,
  type SQLRenameTable,
  type SQLTableReference,
} from '../../../../../core';
import { PostgreSQLJSON } from '../json';

const addIdentifier = (
  name: string,
  { builder, mapper, serializer }: SQLProcessorContext,
): void => {
  builder.addSQL(
    mapper.mapValue(SQLIdentifier.from(name), serializer) as string,
  );
};

const maxNameBytes = 63;

const ensureNameFits = (name: string): void => {
  const bytes = new TextEncoder().encode(name).length;
  if (bytes > maxNameBytes)
    throw new InvalidOperationError(
      `PostgreSQL name "${name}" is ${bytes} bytes long, but PostgreSQL keeps only the first ${maxNameBytes} bytes. Choose a shorter name`,
    );
};

export const PostgreSQLTableReferenceProcessor: SQLProcessor<SQLTableReference> =
  SQLProcessor({
    canHandle: 'SQL_TABLE_REFERENCE',
    handle: (token, context) => {
      ensureNameFits(token.databaseSchemaName);
      ensureNameFits(token.tableName);
      TableReferenceProcessor.handle(token, context);
    },
  });

export const PostgreSQLRenameTableProcessor: SQLProcessor<SQLRenameTable> =
  SQLProcessor({
    canHandle: 'SQL_RENAME_TABLE',
    handle: (token, context) => {
      ensureNameFits(token.newTableName);
      RenameTableProcessor.handle(token, context);
    },
  });

export const PostgreSQLIndexReferenceProcessor: SQLProcessor<SQLIndexReference> =
  SQLProcessor({
    canHandle: 'SQL_INDEX_REFERENCE',
    handle: (token, context) => {
      ensureNameFits(token.indexName);
      IndexReferenceProcessor.handle(token, context);
    },
  });

export const PostgreSQLRenameIndexProcessor: SQLProcessor<SQLRenameIndex> =
  SQLProcessor({
    canHandle: 'SQL_RENAME_INDEX',
    handle: (
      { index: { databaseSchemaName, indexName }, newIndexName },
      context,
    ) => {
      ensureNameFits(newIndexName);
      context.builder.addSQL(
        `ALTER INDEX IF EXISTS ${qualifiedName(databaseSchemaName, indexName, context)} RENAME TO ${context.mapper.mapIdentifier(newIndexName)}`,
      );
    },
  });

const jsonDocumentIndexOpening = (isUnique: boolean): string =>
  isUnique ? '(' : 'USING GIN (';

export const PostgreSQLJSONDocumentIndexTargetProcessor: SQLProcessor<SQLJSONDocumentIndexTarget> =
  SQLProcessor({
    canHandle: 'SQL_JSON_DOCUMENT_INDEX_TARGET',
    handle: (token, context) => {
      context.builder.addSQL(jsonDocumentIndexOpening(token.isUnique));
      addIdentifier(token.columnName, context);
      context.builder.addSQL(')');
    },
  });

export const PostgreSQLCollationProcessor: SQLProcessor<SQLCollation> =
  SQLProcessor({
    canHandle: 'SQL_COLLATION',
    handle: (token, context) => {
      const name = token.collation === 'binary' ? 'C' : `${token.locale}-x-icu`;
      context.builder.addSQL(`COLLATE "${name.replaceAll('"', '""')}"`);
    },
  });

const immutableTimestampFunctions: Record<string, string> = {
  SQL_COLUMN_TIMESTAMP: 'dmb_immutable_timestamp',
  SQL_COLUMN_TIMESTAMPTZ: 'dmb_immutable_timestamptz',
};

const unsupportedPathTypes = [
  'SQL_COLUMN_AUTO_INCREMENT',
  'SQL_COLUMN_SERIAL',
  'SQL_COLUMN_BIGSERIAL',
];

const jsonFieldExpression = (
  addSource: () => void,
  { path, type, collation }: Omit<SQLJSONField, 'source' | 'sqlTokenType'>,
  context: SQLProcessorContext,
): void => {
  const { builder } = context;
  if (type !== undefined && !SQLToken.check(type))
    throw new DataError('Expected an SQL token built by Dumbo');
  const typeName = type?.sqlTokenType;
  const addTextPath = () => {
    addSource();
    builder.addSQL(` #>> ${PostgreSQLJSON.path(path).value}`);
  };

  if (typeName !== undefined && unsupportedPathTypes.includes(typeName))
    throw new InvalidOperationError(
      `JSON path index cannot use the ${typeName} column type`,
    );

  if (typeName === 'SQL_COLUMN_JSON' || typeName === 'SQL_COLUMN_JSONB') {
    addSource();
    builder.addSQL(` ${PostgreSQLJSON.fieldOperator(path)}`);
    return;
  }

  const immutableFunction =
    typeName !== undefined ? immutableTimestampFunctions[typeName] : undefined;
  if (immutableFunction !== undefined) {
    builder.addSQL(`${immutableFunction}(`);
    addTextPath();
    builder.addSQL(')');
    return;
  }

  if (
    type === undefined ||
    typeName === 'SQL_COLUMN_TEXT' ||
    typeName === 'SQL_COLUMN_VARCHAR'
  ) {
    addTextPath();
    if (collation !== undefined) {
      builder.addSQL(' ');
      processSQLToken(collation, context);
    }
    return;
  }

  builder.addSQL('(');
  addTextPath();
  builder.addSQL(')::');
  processSQLToken(type, context);
};

export const PostgreSQLJSONFieldProcessor: SQLProcessor<SQLJSONField> =
  SQLProcessor({
    canHandle: 'SQL_JSON_FIELD',
    handle: (token, context) =>
      jsonFieldExpression(
        () => processSQL(token.source, context),
        token,
        context,
      ),
  });

export const PostgreSQLJSONPathTargetProcessor: SQLProcessor<SQLJSONPathTarget> =
  SQLProcessor({
    canHandle: 'SQL_JSON_PATH_TARGET',
    handle: (token, context) => {
      context.builder.addSQL('((');
      jsonFieldExpression(
        () => addIdentifier(token.columnName, context),
        token,
        context,
      );
      context.builder.addSQL('))');
    },
  });

export const PostgreSQLCreateSchemaProcessor: SQLProcessor<SQLCreateSchema> =
  SQLProcessor({
    canHandle: 'SQL_CREATE_SCHEMA',
    handle: (token, context) => {
      ensureNameFits(token.databaseSchemaName);
      CreateSchemaProcessor.handle(token, context);
    },
  });

export const PostgreSQLImmutableTimestampFunctionsProcessor: SQLProcessor<SQLImmutableTimestampFunctions> =
  SQLProcessor({
    canHandle: 'SQL_IMMUTABLE_TIMESTAMP_FUNCTIONS',
    handle: (_, { builder }) => {
      builder.addSQL(`CREATE OR REPLACE FUNCTION dmb_immutable_timestamptz(value TEXT)
RETURNS TIMESTAMPTZ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT value::timestamptz $$;
CREATE OR REPLACE FUNCTION dmb_immutable_timestamp(value TEXT)
RETURNS TIMESTAMP LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT value::timestamp $$;`);
    },
  });
