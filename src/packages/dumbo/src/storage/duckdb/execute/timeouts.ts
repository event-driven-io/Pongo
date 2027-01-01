import { InvalidOperationError, tracer, type SQLTimeouts } from '../../../core';
import type { DuckDBClient } from '../connections/connection';
import { mapDuckDBError } from '../errors/errorMapper';

export type DuckDBTimeouts = Pick<SQLTimeouts, 'statementMS'>;

export const validateDuckDBTimeouts = (
  timeouts: SQLTimeouts | undefined,
): void => {
  for (const [name, value] of Object.entries(timeouts ?? {})) {
    if (value === undefined) continue;
    if (
      name !== 'statementMS' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 2147483647
    )
      throw new InvalidOperationError(
        `Unsupported DuckDB timeout ${name}: ${value}`,
      );
  }
};

type PreviousTimeout = bigint | undefined;

const setStatementTimeout = (client: DuckDBClient, value: number | bigint) =>
  client.run(`SET SESSION max_execution_time = ${value}`);

const statementTimeout = async (client: DuckDBClient): Promise<bigint> => {
  const reader = await client.runAndReadAll(
    `SELECT current_setting('max_execution_time') AS timeout`,
  );
  return reader.getRowObjects()[0]!.timeout as bigint;
};

export const setTimeouts = async (
  client: DuckDBClient,
  timeouts: DuckDBTimeouts | undefined,
): Promise<PreviousTimeout> => {
  validateDuckDBTimeouts(timeouts);
  if (timeouts?.statementMS === undefined) return undefined;

  try {
    const previous = await statementTimeout(client);
    await setStatementTimeout(client, timeouts.statementMS);
    return previous;
  } catch (error) {
    tracer.error('db:sql:timeouts:set:error', { error });
    throw mapDuckDBError(error);
  }
};

export const restoreTimeouts = async (
  client: DuckDBClient,
  previous: PreviousTimeout,
): Promise<void> => {
  if (previous === undefined) return;

  try {
    await setStatementTimeout(client, previous);
  } catch (error) {
    tracer.warn('db:sql:timeouts:restore:error', { error });
  }
};
