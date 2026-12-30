import { SQL, SQLCreateTable, type SQLTableReference } from '../../../sql';
import type { AnyColumnSchemaComponent } from '../columns/columnSchemaComponent';

export const createTableSQL = (
  table: Readonly<{
    fullName: SQLTableReference;
    columns: Readonly<Record<string, AnyColumnSchemaComponent>>;
  }>,
): SQL =>
  SQL`${SQLCreateTable.from({
    table: table.fullName,
    columns: Object.values(table.columns),
  })}`;
