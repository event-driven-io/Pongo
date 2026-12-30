import {
  CreateSequenceProcessor,
  defaultProcessorsRegistry,
  mapSQLIdentifier,
  NextValueProcessor,
  registerFormatter,
  SQLFormatter,
  SQLProcessorsRegistry,
} from '../../../../../core';
import {
  PostgreSQLArrayProcessor,
  PostgreSQLCastProcessor,
  PostgreSQLLikeProcessor,
  postgreSQLColumnProcessors,
  PostgreSQLCollationProcessor,
  PostgreSQLDropIndexProcessor,
  PostgreSQLRenameIndexProcessor,
  PostgreSQLImmutableTimestampFunctionsProcessor,
  PostgreSQLCreateSchemaProcessor,
  PostgreSQLRenameTableProcessor,
  PostgreSQLExpandSQLInProcessor,
  PostgreSQLIndexReferenceProcessor,
  PostgreSQLJSONDocumentIndexTargetProcessor,
  PostgreSQLJSONFieldProcessor,
  postgreSQLJSONProcessors,
  PostgreSQLJSONPathTargetProcessor,
  PostgreSQLSequenceReferenceProcessor,
  PostgreSQLTableReferenceProcessor,
} from '../processors';
import reservedMap from './reserved';

let postgreSQLProcessors: SQLProcessorsRegistry | undefined;

const postgreSQLProcessorsRegistry = (): SQLProcessorsRegistry =>
  (postgreSQLProcessors ??= SQLProcessorsRegistry({
    from: defaultProcessorsRegistry,
  })
    .register(postgreSQLColumnProcessors)
    .register(
      PostgreSQLArrayProcessor,
      PostgreSQLCastProcessor,
      PostgreSQLLikeProcessor,
      PostgreSQLExpandSQLInProcessor,
      PostgreSQLTableReferenceProcessor,
      PostgreSQLSequenceReferenceProcessor,
      CreateSequenceProcessor,
      NextValueProcessor,
      PostgreSQLCreateSchemaProcessor,
      PostgreSQLRenameTableProcessor,
      PostgreSQLIndexReferenceProcessor,
      PostgreSQLJSONDocumentIndexTargetProcessor,
      PostgreSQLJSONFieldProcessor,
      PostgreSQLJSONPathTargetProcessor,
      PostgreSQLCollationProcessor,
      PostgreSQLDropIndexProcessor,
      PostgreSQLRenameIndexProcessor,
      PostgreSQLImmutableTimestampFunctionsProcessor,
      ...postgreSQLJSONProcessors,
    ));

const pgFormatter: SQLFormatter = SQLFormatter({
  processorsRegistry: {
    get: (tokenType) => postgreSQLProcessorsRegistry().get(tokenType),
    all: () => postgreSQLProcessorsRegistry().all(),
  },
  valueMapper: {
    mapDate: (value: Date): unknown =>
      value.toISOString().replace('T', ' ').replace('Z', '+00'),
    mapPlaceholder: (index: number): string => `$${index + 1}`,
    mapIdentifier: (value: string): string =>
      mapSQLIdentifier(value, { reservedWords: reservedMap }),
    mapArray: (values: unknown[]): unknown[] => values,
  },
});

registerFormatter('PostgreSQL', pgFormatter);

// Export the original functions if needed
export { pgFormatter };
