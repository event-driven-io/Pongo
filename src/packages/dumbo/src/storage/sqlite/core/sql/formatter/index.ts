import {
  defaultProcessorsRegistry,
  registerFormatter,
  SQLFormatter,
  SQLProcessorsRegistry,
} from '../../../../../core/sql';
import {
  SQLiteCastProcessor,
  SQLiteLikeProcessor,
  sqliteColumnProcessors,
  SQLiteCreateSchemaProcessor,
  SQLiteCreateSequenceProcessor,
  SQLiteNextValueProcessor,
  SQLiteRenameTableProcessor,
  SQLiteIndexReferenceProcessor,
  SQLiteJSONDocumentIndexTargetProcessor,
  SQLiteJSONFieldProcessor,
  sqliteJSONProcessors,
  SQLiteJSONPathTargetProcessor,
  SQLiteCollationProcessor,
  SQLiteDropIndexProcessor,
  SQLiteRenameIndexProcessor,
  SQLiteImmutableTimestampFunctionsProcessor,
  SQLiteTableReferenceProcessor,
} from '../processors';

let sqliteSQLProcessors: SQLProcessorsRegistry | undefined;

const sqliteSQLProcessorsRegistry = (): SQLProcessorsRegistry =>
  (sqliteSQLProcessors ??= SQLProcessorsRegistry({
    from: defaultProcessorsRegistry,
  })
    .register(sqliteColumnProcessors)
    .register(
      SQLiteCastProcessor,
      SQLiteLikeProcessor,
      SQLiteTableReferenceProcessor,
      SQLiteCreateSchemaProcessor,
      SQLiteCreateSequenceProcessor,
      SQLiteNextValueProcessor,
      SQLiteRenameTableProcessor,
      SQLiteIndexReferenceProcessor,
      SQLiteJSONDocumentIndexTargetProcessor,
      SQLiteJSONFieldProcessor,
      ...sqliteJSONProcessors,
      SQLiteJSONPathTargetProcessor,
      SQLiteCollationProcessor,
      SQLiteDropIndexProcessor,
      SQLiteRenameIndexProcessor,
      SQLiteImmutableTimestampFunctionsProcessor,
    ));

const sqliteFormatter: SQLFormatter = SQLFormatter({
  processorsRegistry: {
    get: (tokenType) => sqliteSQLProcessorsRegistry().get(tokenType),
    all: () => sqliteSQLProcessorsRegistry().all(),
  },
});

registerFormatter('SQLite', sqliteFormatter);

export { sqliteFormatter };
