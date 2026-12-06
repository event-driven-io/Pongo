import {
  InvalidOperationError,
  single,
  SQL,
  tracer,
  type JSONSerializer,
  type SQLQueryOptions,
} from '../../../../core';
import { pgFormatter } from '../../core';
import { mapPostgresError } from '../../core/errors/errorMapper';
import type { PgClientOrPoolClient } from '../connections';

const statementTimeout = {
  option: 'timeoutMS',
  name: 'statement_timeout',
  minimum: 1,
} as const;

const timeoutSettings = [
  statementTimeout,
  { option: 'lockTimeoutMS', name: 'lock_timeout', minimum: 0 },
] as const;

type TimeoutSetting = (typeof timeoutSettings)[number];
type PreviousTimeout = { name: TimeoutSetting['name']; value: string };
type PreviousTimeouts = { settings: PreviousTimeout[]; local: boolean };

const timeoutSQL = {
  set: (setting: TimeoutSetting, timeoutMS: number, local: boolean): SQL => {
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

export const statementTimeoutSQL = {
  set: (timeoutMS: number, scope: 'session' | 'transaction'): SQL =>
    SQL`SELECT ${timeoutSQL.set(statementTimeout, timeoutMS, scope === 'transaction')}`,
  restore: (previousTimeout: string): SQL =>
    SQL`SELECT ${timeoutSQL.restore({ name: statementTimeout.name, value: previousTimeout }, false)}`,
};

export const setTimeouts = async (
  client: PgClientOrPoolClient,
  options: SQLQueryOptions | undefined,
  serializer: JSONSerializer,
): Promise<PreviousTimeouts | undefined> => {
  const configured = timeoutSettings.flatMap((setting) => {
    const value = options?.[setting.option];
    return value === undefined || (value === 0 && setting.minimum > 0)
      ? []
      : [{ setting, value }];
  });
  if (configured.length === 0) return undefined;

  const local = client.getTransactionStatus() === 'T';
  const { query } = pgFormatter.format(
    SQL`SELECT ${SQL.merge(
      configured.map(({ setting, value }) =>
        timeoutSQL.set(setting, value, local),
      ),
      ', ',
    )}`,
    { serializer },
  );
  try {
    const previous = await single(
      client.query<Record<TimeoutSetting['name'], string>>(query),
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
): Promise<void> => {
  if (previousTimeouts === undefined) return;

  const { settings, local } = previousTimeouts;
  const { query } = pgFormatter.format(
    SQL`SELECT ${SQL.merge(
      settings.map((previous) => timeoutSQL.restore(previous, local)),
      ', ',
    )}`,
    { serializer },
  );
  await client
    .query(query)
    .catch((error: unknown) =>
      tracer.warn('db:sql:timeouts:restore:error', { error }),
    );
};
