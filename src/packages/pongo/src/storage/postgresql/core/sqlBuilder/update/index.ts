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
  let query = currentUpdateQuery;
  for (const key of Object.keys(unset)) {
    query = SQL`${SQL.json.remove(query, [key])}`;
  }
  return query;
};

export const buildIncQuery = <T>(
  inc: $inc<T>,
  currentUpdateQuery: SQL,
): SQL => {
  for (const [key, value] of Object.entries(inc)) {
    const current = SQL.json.field('data', key);
    const incremented =
      typeof value === 'bigint'
        ? SQL`(COALESCE((${current})::BIGINT, 0) + ${value})::TEXT`
        : SQL`COALESCE((${current})::NUMERIC, 0) + ${value}`;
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
    const current = SQL.json.field('data', key, {
      type: SQL.column.type.JSONB(),
    });
    currentUpdateQuery = SQL`${SQL.json.set(
      currentUpdateQuery,
      key,
      SQL.json.append(current, JSONParam.value(value, serializer)),
    )}`;
  }
  return currentUpdateQuery;
};
