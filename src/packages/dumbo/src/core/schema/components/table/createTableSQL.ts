import {
  SQL,
  SQLColumnToken,
  SQLCreateTable,
  SQLNextValue,
  type SQLTableReference,
} from '../../../sql';
import type { AnyColumnSchemaComponent } from '../columns/columnSchemaComponent';
import type { SequenceComponent } from '../sequence';

const useTableSequence = (
  column: AnyColumnSchemaComponent,
  sequences: ReadonlyArray<SequenceComponent>,
): SQLColumnToken => {
  const defaultValue: unknown = column.default;
  if (!SQLNextValue.check(defaultValue)) return column;

  const sequence = sequences.find(
    ({ sequenceName }) => sequenceName === defaultValue.sequence.sequenceName,
  );
  return sequence === undefined
    ? column
    : SQLColumnToken.from({ ...column, default: sequence.nextValue });
};

export const createTableSQL = (
  table: Readonly<{
    fullName: SQLTableReference;
    columns: Readonly<Record<string, AnyColumnSchemaComponent>>;
    sequences?: Readonly<Record<string, SequenceComponent>> | undefined;
  }>,
): SQL => {
  const sequences = Object.values(table.sequences ?? {});

  return SQL`${SQLCreateTable.from({
    table: table.fullName,
    columns: Object.values(table.columns).map((column) =>
      useTableSequence(column, sequences),
    ),
  })}`;
};
