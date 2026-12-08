import { createHash } from 'node:crypto';
import {
  dedupeMigrations,
  indexComponent,
  JSONSerializer,
  SQL,
  type IndexSQLContext,
  type SQLMigration,
} from '@event-driven-io/dumbo';
import { pgFormatter, PostgreSQLJSON } from '@event-driven-io/dumbo/postgresql';
import { isPongoCollectionComponent, type PongoDbSchema } from '../../../core';

const supportIndexName = (
  kind: 'value' | 'data',
  databaseSchemaName: string,
  identifier: string,
): string =>
  `pongo_${kind}_${createHash('sha256')
    .update(JSON.stringify([databaseSchemaName, identifier]))
    .digest('hex')
    .slice(0, 20)}`;

const documentSearchIndex = ({
  tableReference,
  indexReference,
}: IndexSQLContext): SQL => {
  const tableName = SQL.literal(
    pgFormatter.format(tableReference, { serializer: JSONSerializer }).query,
  );
  const body = SQL`BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_am am ON am.oid = c.relam
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      JOIN pg_opclass op ON op.oid = i.indclass[0]
      JOIN pg_namespace ns ON ns.oid = op.opcnamespace AND ns.nspname = 'pg_catalog'
      WHERE i.indrelid = ${tableName}::regclass AND am.amname = 'gin'
        AND a.attname = 'data' AND i.indnkeyatts = 1
        AND i.indexprs IS NULL AND i.indpred IS NULL AND i.indisvalid
        AND op.opcname IN ('jsonb_ops', 'jsonb_path_ops')
    ) THEN
      CREATE INDEX IF NOT EXISTS ${indexReference} ON ${tableReference} USING GIN (data);
    END IF;
  END`;
  return SQL`DO ${SQL.literal(pgFormatter.format(body, { serializer: JSONSerializer }).query)}`;
};

const valueSearchIndex =
  (field: SQL) =>
  ({ tableReference, indexReference }: IndexSQLContext): SQL => {
    const tableName = SQL.literal(
      pgFormatter.format(tableReference, { serializer: JSONSerializer }).query,
    );
    const expression = pgFormatter.format(field, {
      serializer: JSONSerializer,
    }).query;
    const body = SQL`BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_am am ON am.oid = c.relam
      JOIN pg_opclass op ON op.oid = i.indclass[0]
      JOIN pg_namespace ns ON ns.oid = op.opcnamespace AND ns.nspname = 'pg_catalog'
      WHERE i.indrelid = ${tableName}::regclass AND am.amname = 'btree'
        AND i.indnkeyatts = 1 AND i.indoption[0] = 2
        AND i.indexprs IS NOT NULL AND i.indpred IS NULL AND i.indisvalid
        AND op.opcname = 'jsonb_ops'
        AND pg_get_indexdef(i.indexrelid, 1, TRUE) = ${SQL.literal(expression)}
    ) THEN
      CREATE INDEX IF NOT EXISTS ${indexReference} ON ${tableReference} (${field} ASC NULLS FIRST);
    END IF;
  END`;
    return SQL`DO ${SQL.literal(pgFormatter.format(body, { serializer: JSONSerializer }).query)}`;
  };

export const postgresMigrations = (
  component: PongoDbSchema,
): ReadonlyArray<SQLMigration> => {
  const migrations = [...component.migrations()];
  for (const schema of Object.values(component.schemas)) {
    for (const table of Object.values(schema.tables)) {
      if (!isPongoCollectionComponent(table)) continue;
      const pathIndexes = Object.values(table.indexes).filter(
        (index) => index.target?.targetType === 'jsonPath',
      );
      if (!pathIndexes.length) continue;
      const paths = new Set<string>();
      for (const index of pathIndexes) {
        const target = index.target;
        if (target?.targetType !== 'jsonPath') continue;
        const path =
          typeof target.path === 'string'
            ? target.path.split('.')
            : target.path;
        const pathKey = JSON.stringify(path);
        if (paths.has(pathKey)) continue;
        paths.add(pathKey);
        const field =
          path.length === 1
            ? SQL`(data -> ${SQL.literal(path[0]!)}::text)`
            : SQL`(data #> ${PostgreSQLJSON.path(path)}::text[])`;
        migrations.push(
          ...indexComponent({
            indexName: supportIndexName(
              'value',
              table.fullName.databaseSchemaName,
              JSON.stringify([table.tableName, path]),
            ),
            kind: 'pongo_index',
            columnNames: ['data'],
            isUnique: false,
            tableReference: table.fullName,
            sql: valueSearchIndex(field),
          }).migrations(),
        );
      }
      migrations.push(
        ...indexComponent({
          indexName: supportIndexName(
            'data',
            table.fullName.databaseSchemaName,
            table.tableName,
          ),
          kind: 'pongo_index',
          columnNames: ['data'],
          isUnique: false,
          tableReference: table.fullName,
          sql: documentSearchIndex,
        }).migrations(),
      );
    }
  }
  return dedupeMigrations(migrations);
};
