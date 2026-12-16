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
    buildParentsQuery(update, SQL`data`),
  );
};

const isPositionUnset = (path: string) => {
  const segments = SQL.json.pathParts(path);
  return segments.length > 1 && isPosition(segments.at(-1)!);
};

export const buildParentsQuery = <T>(
  update: PongoUpdate<T>,
  currentUpdateQuery: SQL,
): SQL => {
  const arrayChanges = new Map(
    arrayParentsChangedByPosition(update).map((change) => [
      change.parent,
      change,
    ]),
  );
  const ancestors = new Set(
    [update.$set, update.$inc, update.$push]
      .flatMap((fields) => Object.keys(fields ?? {}))
      .flatMap((path) =>
        SQL.json
          .pathParts(path)
          .slice(0, -1)
          .map((_, index, segments) => segments.slice(0, index + 1).join('.')),
      ),
  );

  return [...new Set([...ancestors, ...arrayChanges.keys()])]
    .sort((a, b) => SQL.json.pathParts(a).length - SQL.json.pathParts(b).length)
    .reduce<SQL>((query, parent) => {
      const { padTo = 0, unset = [] } = arrayChanges.get(parent) ?? {};
      const padded =
        padTo > 0
          ? SQL`${SQL.json.padArray(storedValue(parent), padTo)}`
          : SQL`${storedValue(parent)}`;
      const value = unset.reduce<SQL>(
        (current, key) => SQL`${SQL.json.without(current, key)}`,
        padded,
      );
      return ancestors.has(parent)
        ? SQL`${SQL.json.set(query, parent, SQL.json.coalesce(value, {}))}`
        : SQL`${SQL.json.replace(query, parent, value)}`;
    }, currentUpdateQuery);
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
