import { DataError, NotRegisteredError } from '../../errors';
import type {
  SQLCreateSequence,
  SQLCreateTable,
  SQLIn,
  SQLLiteral,
  SQLNextValue,
  SQLSequenceReference,
} from '../tokens';
import { isDefaultDatabaseSchema } from '../defaultDatabaseSchemaName';
import { SQLArray, SQLIdentifier, SQLJSONList } from '../tokens';
import {
  processSQLToken,
  SQLProcessor,
  type SQLProcessorContext,
} from './sqlProcessor';

export const ExpandArrayProcessor: SQLProcessor<SQLArray> = SQLProcessor({
  canHandle: 'SQL_ARRAY',
  handle: (
    token: SQLArray,
    { builder, serializer, mapper }: SQLProcessorContext,
  ) => {
    if (token.value.length === 0) {
      throw new DataError(
        "Empty arrays are not supported. If you're using it with SELECT IN statement Use SQL.in(column, array) helper instead.",
      );
    }
    builder.addParams(mapper.mapValue(token.value, serializer) as unknown[]);
  },
});

export const ExpandSQLInProcessor: SQLProcessor<SQLIn> = SQLProcessor({
  canHandle: 'SQL_IN',
  handle: (token: SQLIn, context: SQLProcessorContext) => {
    const { builder, mapper, processorsRegistry, serializer } = context;
    const { values: inValues, column } = token;

    if (SQLJSONList.check(inValues))
      throw new NotRegisteredError(
        'No SQL processor registered for token type: SQL_JSON_LIST',
      );

    if (!SQLArray.check(inValues))
      throw new DataError(
        'IN values must be an array or a JSON list built by Dumbo',
      );

    if (inValues.value.length === 0) {
      builder.addParam(mapper.mapValue(false, serializer));
      return;
    }

    if (SQLIdentifier.check(column))
      builder.addSQL(mapper.mapIdentifier(column.value));
    else processSQLToken(column, context);
    builder.addSQL(` IN (`);

    const arrayProcessor = processorsRegistry.get(SQLArray.type);

    if (!arrayProcessor) {
      throw new NotRegisteredError(
        'No sql processor registered for an array. Cannot expand IN statement',
      );
    }

    arrayProcessor.handle(inValues, {
      builder,
      mapper,
      processorsRegistry,
      serializer: serializer,
    });
    builder.addSQL(`)`);
  },
});

export const FormatIdentifierProcessor: SQLProcessor<SQLIdentifier> =
  SQLProcessor({
    canHandle: 'SQL_IDENTIFIER',
    handle: (
      token: SQLIdentifier,
      { builder, mapper, serializer }: SQLProcessorContext,
    ) => {
      // TODO: use MapIdentifier from mapper
      builder.addSQL(mapper.mapValue(token, serializer) as string);
    },
  });

export const MapLiteralProcessor: SQLProcessor<SQLLiteral> = SQLProcessor({
  canHandle: 'SQL_LITERAL',
  handle: (
    token: SQLLiteral,
    { builder, mapper, serializer }: SQLProcessorContext,
  ) => builder.addParam(mapper.mapValue(token.value, serializer)),
});

export const CreateTableProcessor: SQLProcessor<SQLCreateTable> = SQLProcessor({
  canHandle: 'SQL_CREATE_TABLE',
  handle: (
    { table, columns }: SQLCreateTable,
    context: SQLProcessorContext,
  ) => {
    context.builder.addSQL('CREATE TABLE IF NOT EXISTS ');
    processSQLToken(table, context);
    context.builder.addSQL(' (');
    columns.forEach((column, index) => {
      if (index > 0) context.builder.addSQL(', ');
      processSQLToken(column, context);
    });
    context.builder.addSQL(')');
  },
});

const sequenceName = (
  { databaseSchemaName, sequenceName }: SQLSequenceReference,
  { mapper }: SQLProcessorContext,
): string =>
  isDefaultDatabaseSchema(databaseSchemaName)
    ? mapper.mapIdentifier(sequenceName)
    : `${mapper.mapIdentifier(databaseSchemaName)}.${mapper.mapIdentifier(sequenceName)}`;

export const SequenceReferenceProcessor: SQLProcessor<SQLSequenceReference> =
  SQLProcessor({
    canHandle: 'SQL_SEQUENCE_REFERENCE',
    handle: (token: SQLSequenceReference, context: SQLProcessorContext) =>
      context.builder.addSQL(sequenceName(token, context)),
  });

export const CreateSequenceProcessor: SQLProcessor<SQLCreateSequence> =
  SQLProcessor({
    canHandle: 'SQL_CREATE_SEQUENCE',
    handle: (
      { sequence, startWith, incrementBy }: SQLCreateSequence,
      context: SQLProcessorContext,
    ) => {
      context.builder.addSQL('CREATE SEQUENCE IF NOT EXISTS ');
      processSQLToken(sequence, context);
      if (startWith !== undefined)
        context.builder.addSQL(` START WITH ${startWith}`);
      if (incrementBy !== undefined)
        context.builder.addSQL(` INCREMENT BY ${incrementBy}`);
    },
  });

export const NextValueProcessor: SQLProcessor<SQLNextValue> = SQLProcessor({
  canHandle: 'SQL_NEXT_VALUE',
  handle: ({ sequence }: SQLNextValue, context: SQLProcessorContext) =>
    context.builder.addSQL(
      `nextval('${sequenceName(sequence, context).replaceAll("'", "''")}')`,
    ),
});
