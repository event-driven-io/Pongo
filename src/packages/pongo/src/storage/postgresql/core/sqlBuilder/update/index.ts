import { SQL } from '@event-driven-io/dumbo';
import {
  assertUpdatePathsDoNotConflict,
  objectEntries,
  type $inc,
  type $push,
  type $set,
  type $unset,
  type PongoUpdate,
} from '../../../../../core';

const storedValue = (path: string) =>
  SQL.json.field('data', path, { type: SQL.column.type.JSONB() });

export const buildUpdateQuery = <T>(update: PongoUpdate<T>): SQL => {
  assertUpdatePathsDoNotConflict(update);

  return objectEntries(update).reduce(
    (currentUpdateQuery, [op, value]) => {
      switch (op) {
        case '$set':
          return buildSetQuery(value, currentUpdateQuery);
        case '$unset':
          return buildUnsetQuery(value, currentUpdateQuery);
        case '$inc':
          return buildIncQuery(value, currentUpdateQuery);
        case '$push':
          return buildPushQuery(value, currentUpdateQuery);
        default:
          return currentUpdateQuery;
      }
    },
    buildMissingParentsQuery(update, SQL`data`),
  );
};

export const buildMissingParentsQuery = <T>(
  update: PongoUpdate<T>,
  currentUpdateQuery: SQL,
): SQL => {
  const parents = new Set(
    [update.$set, update.$inc, update.$push]
      .flatMap((fields) => Object.keys(fields ?? {}))
      .flatMap((path) =>
        path
          .split('.')
          .slice(0, -1)
          .map((_, index, segments) => segments.slice(0, index + 1).join('.')),
      ),
  );
  return [...parents]
    .sort((a, b) => a.split('.').length - b.split('.').length)
    .reduce<SQL>(
      (query, parent) =>
        SQL`${SQL.json.set(
          query,
          parent,
          SQL`COALESCE(${storedValue(parent)}, ${SQL.json.value(SQL.literal('{}'))})`,
        )}`,
      currentUpdateQuery,
    );
};

export const buildSetQuery = <T>(set: $set<T>, currentUpdateQuery: SQL): SQL =>
  Object.entries(set)
    .filter(([, value]) => value !== undefined)
    .reduce(
      (query, [key, value]) => SQL`${SQL.json.set(query, key, value)}`,
      currentUpdateQuery,
    );

export const buildUnsetQuery = <T>(
  unset: $unset<T>,
  currentUpdateQuery: SQL,
): SQL =>
  Object.keys(unset).reduce<SQL>(
    (query, key) => SQL`${SQL.json.remove(query, key)}`,
    currentUpdateQuery,
  );

export const buildIncQuery = <T>(inc: $inc<T>, currentUpdateQuery: SQL): SQL =>
  Object.entries(inc).reduce(
    (query, [key, value]) =>
      SQL`${SQL.json.set(
        query,
        key,
        typeof value === 'bigint'
          ? SQL.json.of(
              SQL`(COALESCE((${SQL.json.field('data', key)})::BIGINT, 0) + ${value})::TEXT`,
            )
          : SQL.json.increment(storedValue(key), value as number),
      )}`,
    currentUpdateQuery,
  );

export const buildPushQuery = <T>(
  push: $push<T>,
  currentUpdateQuery: SQL,
): SQL =>
  Object.entries(push).reduce(
    (query, [key, value]) =>
      SQL`${SQL.json.set(query, key, SQL.json.append(storedValue(key), value))}`,
    currentUpdateQuery,
  );
