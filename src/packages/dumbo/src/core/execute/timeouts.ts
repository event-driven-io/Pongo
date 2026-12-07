import { InvalidOperationError } from '../errors';

export type SQLTimeouts = {
  statementMS?: number | undefined;
  lockMS?: number | undefined;
  busyMS?: number | undefined;
};

export const unsupportedSQLTimeouts = (): never => {
  throw new InvalidOperationError(
    'This database driver does not support configurable SQL timeouts.',
  );
};

export const rejectSQLTimeouts = (timeouts: SQLTimeouts | undefined): void => {
  if (timeouts === undefined) return;
  if (Object.values(timeouts).some((value) => value !== undefined))
    unsupportedSQLTimeouts();
};

export const mergeSQLTimeouts = <Timeouts extends SQLTimeouts>(
  ...configurations: (Timeouts | undefined)[]
): Timeouts | undefined => {
  let result: Timeouts | undefined;
  for (const configuration of configurations) {
    if (configuration === undefined) continue;
    if (result === undefined) result = { ...configuration };
    else
      for (const key of Object.keys(configuration) as (keyof Timeouts)[]) {
        if (configuration[key] !== undefined) result[key] = configuration[key];
      }
  }
  return result;
};
