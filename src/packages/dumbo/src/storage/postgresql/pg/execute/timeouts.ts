import {
  InvalidOperationError,
  single,
  SQL,
  tracer,
  type JSONSerializer,
  type SQLQueryOptions,
  type QueryResult,
} from '../../../../core';
import { pgFormatter } from '../../core';
import { mapPostgresError } from '../../core/errors/errorMapper';
import type { PgClientOrPoolClient, PgTimeouts } from '../connections';

const statementTimeout = {
  option: 'timeoutMS',
  field: 'statementMS',
  name: 'statement_timeout',
  minimum: 1,
} as const;

const timeoutSettings = [
  statementTimeout,
  {
    option: 'lockTimeoutMS',
    field: 'lockMS',
    name: 'lock_timeout',
    minimum: 0,
  },
] as const;

type TimeoutSetting = (typeof timeoutSettings)[number];
type PreviousTimeout = { name: TimeoutSetting['name']; value: string };
type PreviousTimeouts = { settings: PreviousTimeout[]; local: boolean };

const timeoutSQL = {
  set: (
    setting: Pick<TimeoutSetting, 'name'> & { minimum: number },
    timeoutMS: number,
    local: boolean,
  ): SQL => {
    if (
      !Number.isInteger(timeoutMS) ||
      timeoutMS < setting.minimum ||
      timeoutMS > 2147483647
    )
      throw new InvalidOperationError(
        `${setting.name.replace('_', ' ')} must be an integer between ${setting.minimum} and 2147483647 ms, got ${timeoutMS}`,
      );

    return SQL`current_setting(${SQL.literal(setting.name)}) AS ${SQL.identifier(setting.name)}, set_config(${SQL.literal(setting.name)}, ${SQL.literal(String(timeoutMS))}, ${SQL.plain(String(local))})`;
  },
  restore: ({ name, value }: PreviousTimeout, local: boolean): SQL =>
    SQL`set_config(${SQL.literal(name)}, ${SQL.literal(value)}, ${SQL.plain(String(local))})`,
};

export const restoreTimeoutsSQL = (
  previous: PreviousTimeouts,
  local = previous.local,
): SQL =>
  SQL`SELECT ${SQL.merge(
    previous.settings.map((value) => timeoutSQL.restore(value, local)),
    ', ',
  )}`;

export const setTimeouts = async (
  client: PgClientOrPoolClient,
  options: SQLQueryOptions<PgTimeouts> | undefined,
  serializer: JSONSerializer,
  scope?: 'session' | 'transaction',
  beforeSQL?: SQL,
): Promise<PreviousTimeouts | undefined> => {
  validatePgTimeouts(options?.timeouts);
  const configured = timeoutSettings.flatMap((setting) => {
    const grouped = options?.timeouts?.[setting.field];
    const value = grouped ?? options?.[setting.option];
    return value === undefined ||
      (grouped === undefined && value === 0 && setting.minimum > 0)
      ? []
      : [
          {
            setting: {
              ...setting,
              minimum: grouped === undefined ? setting.minimum : 0,
            },
            value,
          },
        ];
  });
  if (configured.length === 0) return undefined;

  const local =
    scope === undefined
      ? client.getTransactionStatus() === 'T'
      : scope === 'transaction';
  const { query } = pgFormatter.format(
    SQL.merge(
      [
        beforeSQL ?? SQL.EMPTY,
        SQL`SELECT ${SQL.merge(
          configured.map(({ setting, value }) =>
            timeoutSQL.set(setting, value, local),
          ),
          ', ',
        )}`,
      ],
      '; ',
    ),
    { serializer },
  );
  try {
    const result =
      await client.query<Record<TimeoutSetting['name'], string>>(query);
    const previous = await single(
      Promise.resolve(
        Array.isArray(result)
          ? (result[result.length - 1] as QueryResult<
              Record<TimeoutSetting['name'], string>
            >)
          : result,
      ),
    );
    return {
      settings: configured.map(({ setting: { name } }) => ({
        name,
        value: previous[name],
      })),
      local,
    };
  } catch (error) {
    tracer.error('db:sql:timeouts:set:error', { error });
    throw mapPostgresError(error);
  }
};

export const restoreTimeouts = async (
  client: PgClientOrPoolClient,
  previousTimeouts: PreviousTimeouts | undefined,
  serializer: JSONSerializer,
  onRestoreError?: (error: unknown) => void,
): Promise<void> => {
  if (previousTimeouts === undefined) return;

  if (previousTimeouts.local && client.getTransactionStatus() !== 'T') return;
  const { query } = pgFormatter.format(restoreTimeoutsSQL(previousTimeouts), {
    serializer,
  });
  try {
    await client.query(query);
  } catch (error) {
    if (
      previousTimeouts.local &&
      error instanceof Error &&
      'code' in error &&
      error.code === '25P02'
    )
      return;
    onRestoreError?.(error);
    tracer.warn('db:sql:timeouts:restore:error', { error });
  }
};

export const validatePgTimeouts = (timeouts: PgTimeouts | undefined): void => {
  for (const [name, value] of Object.entries(timeouts ?? {})) {
    if (value === undefined) continue;
    if (
      !timeoutSettings.some((setting) => setting.field === name) ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 2147483647
    )
      throw new InvalidOperationError(
        `Unsupported PostgreSQL timeout ${name}: ${value}`,
      );
  }
};
