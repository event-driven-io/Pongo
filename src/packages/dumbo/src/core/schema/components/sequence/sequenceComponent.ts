import { InvalidOperationError } from '../../../errors';
import {
  DefaultDatabaseSchemaName,
  SQL,
  SQLCreateSequence,
  SQLNextValue,
  SQLSequenceReference,
} from '../../../sql';
import { migrationName, schemaSegments } from '../../migrators/migrationName';
import { schemaComponent, type SchemaComponent } from '../../schemaComponent';
import { sqlMigration } from '../../sqlMigration';

export type SequenceComponent<SequenceName extends string = string> =
  SchemaComponent<'sequence'> &
    Readonly<{
      sequenceName: SequenceName;
      fullName: SQLSequenceReference;
      nextValue: SQLNextValue;
      withDatabaseSchemaName: (
        databaseSchemaName: string,
      ) => SequenceComponent<SequenceName>;
    }>;

export type SequenceComponentOptions<SequenceName extends string = string> =
  Readonly<{
    sequenceName: SequenceName;
    databaseSchemaName?: string | undefined;
    startWith?: number | bigint | undefined;
    incrementBy?: number | bigint | undefined;
  }>;

const assertWholeNumber = (
  sequenceName: string,
  option: string,
  value: number | bigint | undefined,
): void => {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new InvalidOperationError(
      `Sequence "${sequenceName}" needs a whole number in ${option}, got ${value}`,
    );
};

export const sequenceComponent = <const SequenceName extends string>(
  options: SequenceComponentOptions<SequenceName>,
): SequenceComponent<SequenceName> => {
  const { sequenceName, startWith, incrementBy } = options;
  assertWholeNumber(sequenceName, 'startWith', startWith);
  assertWholeNumber(sequenceName, 'incrementBy', incrementBy);

  const fullName = SQLSequenceReference.from({
    databaseSchemaName: options.databaseSchemaName ?? DefaultDatabaseSchemaName,
    sequenceName,
  });

  return {
    ...schemaComponent('sequence', {
      migrations: () => [
        sqlMigration(
          migrationName(
            'sequence',
            undefined,
            [...schemaSegments(fullName.databaseSchemaName), sequenceName],
            'create',
          ),
          [
            SQL`${SQLCreateSequence.from({ sequence: fullName, startWith, incrementBy })}`,
          ],
        ),
      ],
    }),
    sequenceName,
    fullName,
    nextValue: SQLNextValue.from({ sequence: fullName }),
    withDatabaseSchemaName: (databaseSchemaName) =>
      sequenceComponent({ ...options, databaseSchemaName }),
  };
};
