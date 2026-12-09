import { JSONSerializer } from '../serializer';
import type { SQL } from '../sql';

export type MigrationStyle = 'None' | 'EnsureMigrated' | 'CreateOrUpdate';

export type SQLMigrationOptions =
  | {
      ignoreHashMismatch?: false | undefined;
      reapplyOnHashMismatch?: undefined;
    }
  | {
      ignoreHashMismatch: true;
      reapplyOnHashMismatch?: boolean | undefined;
    };

export type SQLMigration = {
  name: string;
  sqls: SQL[];
} & SQLMigrationOptions;

export const sqlMigration = (
  name: string,
  sqls: SQL[],
  options?: SQLMigrationOptions,
): SQLMigration => ({
  name,
  sqls,
  ...options,
});

export const haveSameSQL = (a: SQLMigration, b: SQLMigration): boolean =>
  JSONSerializer.serialize(a.sqls) === JSONSerializer.serialize(b.sqls);
