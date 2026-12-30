import {
  defaultProcessorsRegistry,
  registerFormatter,
  SQLFormatter,
  SQLProcessorsRegistry,
} from '../../../core';
import {
  DuckDBArrayProcessor,
  DuckDBCastProcessor,
  duckdbColumnProcessors,
  DuckDBCreateSchemaProcessor,
  DuckDBCreateTableProcessor,
  DuckDBDropIndexProcessor,
  DuckDBImmutableTimestampFunctionsProcessor,
  DuckDBIndexReferenceProcessor,
  DuckDBInProcessor,
  DuckDBJSONDocumentIndexTargetProcessor,
  DuckDBJSONPathTargetProcessor,
  duckdbJSONProcessors,
  DuckDBLikeProcessor,
  DuckDBRenameIndexProcessor,
  DuckDBRenameTableProcessor,
  DuckDBTableReferenceProcessor,
} from './processors';

let duckdbProcessors: SQLProcessorsRegistry | undefined;

const duckdbProcessorsRegistry = (): SQLProcessorsRegistry =>
  (duckdbProcessors ??= SQLProcessorsRegistry({
    from: defaultProcessorsRegistry,
  })
    .register(duckdbColumnProcessors)
    .register(...duckdbJSONProcessors)
    .register(
      DuckDBArrayProcessor,
      DuckDBInProcessor,
      DuckDBCastProcessor,
      DuckDBLikeProcessor,
      DuckDBTableReferenceProcessor,
      DuckDBCreateSchemaProcessor,
      DuckDBCreateTableProcessor,
      DuckDBRenameTableProcessor,
      DuckDBIndexReferenceProcessor,
      DuckDBDropIndexProcessor,
      DuckDBRenameIndexProcessor,
      DuckDBJSONDocumentIndexTargetProcessor,
      DuckDBJSONPathTargetProcessor,
      DuckDBImmutableTimestampFunctionsProcessor,
    ));

const duckdbFormatter: SQLFormatter = SQLFormatter({
  processorsRegistry: {
    get: (tokenType) => duckdbProcessorsRegistry().get(tokenType),
    all: () => duckdbProcessorsRegistry().all(),
  },
  valueMapper: {
    mapPlaceholder: (index: number): string => `$${index + 1}`,
    mapBigInt: (value: bigint): bigint => value,
    mapIdentifier: (value: string): string =>
      `"${value.replaceAll('"', '""')}"`,
  },
});

registerFormatter('DuckDB', duckdbFormatter);

export { duckdbFormatter };
