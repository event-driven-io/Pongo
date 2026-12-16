import { SQL } from '@event-driven-io/dumbo';
import {
  arrayParentsChangedByPosition,
  assertUpdatePathsDoNotConflict,
  objectEntries,
  type $inc,
  type $push,
  type $set,
  type $unset,
  type PongoUpdate,
} from '../../../../../core';
import { isPosition } from '../../../../../core/collection/fieldPaths';

const storedValue = (path: string) => SQL.json.field('data', path);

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
    buildArrayParentsQuery(update, SQL`data`),
  );
};

const isPositionUnset = (path: string) => {
  const segments = SQL.json.pathParts(path);
  return segments.length > 1 && isPosition(segments.at(-1)!);
};

export const buildArrayParentsQuery = <T>(
  update: PongoUpdate<T>,
  currentUpdateQuery: SQL,
): SQL =>
  arrayParentsChangedByPosition(update)
    .filter(({ padTo, unset }) => padTo > 0 || unset.length > 0)
    .sort(
      (a, b) =>
        SQL.json.pathParts(a.parent).length -
        SQL.json.pathParts(b.parent).length,
    )
    .reduce<SQL>((query, { parent, padTo, unset }) => {
      const padded =
        padTo > 0
          ? SQL`${SQL.json.padArray(storedValue(parent), padTo)}`
          : SQL`${storedValue(parent)}`;
      const value = unset.reduce<SQL>(
        (current, key) => SQL`${SQL.json.without(current, key)}`,
        padded,
      );
      return SQL`${SQL.json.replace(query, parent, value)}`;
    }, currentUpdateQuery);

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
  Object.keys(unset)
    .filter((key) => !isPositionUnset(key))
    .reduce<SQL>(
      (query, key) => SQL`${SQL.json.remove(query, key)}`,
      currentUpdateQuery,
    );

export const buildIncQuery = <T>(inc: $inc<T>, currentUpdateQuery: SQL): SQL =>
  Object.entries(inc).reduce(
    (query, [key, value]) =>
      SQL`${SQL.json.set(
        query,
        key,
        SQL.json.increment(storedValue(key), value as number | bigint),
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
