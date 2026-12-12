import {
  isDefaultDatabaseSchema,
  type AnyDatabaseComponent,
} from '@event-driven-io/dumbo';
import { PongoError } from '../errors';
import { isPongoCollectionComponent, type PongoCollectionComponent } from '.';

export const databaseSchemaLabel = (databaseSchemaName: string): string =>
  isDefaultDatabaseSchema(databaseSchemaName)
    ? 'the default database schema'
    : `database schema "${databaseSchemaName}"`;

export const declaredPongoCollection = (
  database: AnyDatabaseComponent,
  tableName: string,
  databaseSchemaName: string,
): PongoCollectionComponent | undefined => {
  const declared = database.findTable({ tableName, databaseSchemaName });
  if (declared !== undefined && !isPongoCollectionComponent(declared))
    throw new PongoError(
      `Table "${tableName}" in ${databaseSchemaLabel(databaseSchemaName)} is not a Pongo collection`,
    );
  return declared;
};
