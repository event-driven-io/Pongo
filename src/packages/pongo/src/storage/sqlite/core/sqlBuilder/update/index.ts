import type { JSONSerializer } from '@event-driven-io/dumbo';
import { JSONParam, SQL } from '@event-driven-io/dumbo';
import {
  objectEntries,
  type $inc,
  type $push,
  type $set,
  type $unset,
  type PongoUpdate,
} from '../../../../../core';

export const buildUpdateQuery = <T>(
  update: PongoUpdate<T>,
  serializer: JSONSerializer,
): SQL =>
  objectEntries(update).reduce(
    (currentUpdateQuery, [op, value]) => {
      switch (op) {
        case '$set':
          return buildSetQuery(value, currentUpdateQuery, serializer);
        case '$unset':
          return buildUnsetQuery(value, currentUpdateQuery);
        case '$inc':
          return buildIncQuery(value, currentUpdateQuery);
        case '$push':
          return buildPushQuery(value, currentUpdateQuery, serializer);
        default:
          return currentUpdateQuery;
      }
    },
    SQL`data`,
  );

export const buildSetQuery = <T>(
  set: $set<T>,
  currentUpdateQuery: SQL,
  serializer: JSONSerializer,
): SQL =>
  SQL`${SQL.json.merge(currentUpdateQuery, JSONParam.value(set, serializer))}`;

export const buildUnsetQuery = <T>(
  unset: $unset<T>,
  currentUpdateQuery: SQL,
): SQL => {
  const keys = Object.keys(unset);
  let query = currentUpdateQuery;
  for (const key of keys) {
    query = SQL`${SQL.json.remove(query, key)}`;
  }
  return query;
};

export const buildIncQuery = <T>(
  inc: $inc<T>,
  currentUpdateQuery: SQL,
): SQL => {
  for (const [key, value] of Object.entries(inc)) {
    const current = SQL.json.field(currentUpdateQuery, key);
    const incremented =
      typeof value === 'bigint'
        ? SQL`CAST((COALESCE(${current}, 0) + ${value}) AS TEXT)`
        : SQL`COALESCE(${current}, 0) + ${value}`;
    currentUpdateQuery = SQL`${SQL.json.set(currentUpdateQuery, key, SQL.json.of(incremented))}`;
  }
  return currentUpdateQuery;
};

export const buildPushQuery = <T>(
  push: $push<T>,
  currentUpdateQuery: SQL,
  serializer: JSONSerializer,
): SQL => {
  for (const [key, value] of Object.entries(push)) {
    currentUpdateQuery = SQL`${SQL.json.set(
      currentUpdateQuery,
      key,
      SQL.json.append(
        SQL.json.field(currentUpdateQuery, key),
        JSONParam.value(value, serializer),
      ),
    )}`;
  }
  return currentUpdateQuery;
};
