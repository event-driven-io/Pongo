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
    SQL`data`,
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
              SQL`CAST((COALESCE(${SQL.json.field('data', key)}, 0) + ${value}) AS TEXT)`,
            )
          : SQL.json.increment(SQL.json.field('data', key), value as number),
      )}`,
    currentUpdateQuery,
  );

export const buildPushQuery = <T>(
  push: $push<T>,
  currentUpdateQuery: SQL,
): SQL =>
  Object.entries(push).reduce(
    (query, [key, value]) =>
      SQL`${SQL.json.set(query, key, SQL.json.append(SQL.json.field('data', key), value))}`,
    currentUpdateQuery,
  );
