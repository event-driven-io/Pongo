import type { SQL } from '@event-driven-io/dumbo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  MaybePromise,
  PongoCollection,
  PongoCollectionSQLBuilder,
} from '../core';
import {
  filterIndexingCases,
  filterIndexingQuery,
  filteredOperations,
  seedFilterIndexingCollection,
  type FilterIndexDocument,
  type FilterIndexProfile,
} from './filterIndexing.cases';

export type FilterIndexingFactory = () => MaybePromise<{
  collection: PongoCollection<FilterIndexDocument>;
  builder: PongoCollectionSQLBuilder;
  tableScan: string;
  sort: string;
  analyze: () => Promise<unknown>;
  close: () => Promise<void>;
}>;

export const testQueryIndexing = (
  factory: FilterIndexingFactory,
  options: { profile: FilterIndexProfile; tableName: string },
) => {
  describe('query indexing features', () => {
    let fixture: Awaited<ReturnType<FilterIndexingFactory>>;
    const { profile, tableName } = options;
    const primaryKey =
      profile === 'sqlite'
        ? `sqlite_autoindex_${tableName}_1`
        : `${tableName}_pkey`;

    beforeAll(async () => {
      fixture = await factory();
      await seedFilterIndexingCollection(fixture.collection);
      await fixture.analyze();
    });

    afterAll(async () => {
      await fixture?.close();
    });

    const planFor = async (sql: SQL) =>
      (await fixture.collection.sql.explain(sql)).join('\n');

    describe.each(filteredOperations)('%s', (operation) => {
      it.each(filterIndexingCases(profile, tableName))(
        'uses the expected access path for $name',
        async ({ filter, index, ids }) => {
          const { collection, builder, tableScan } = fixture;
          const plan = await planFor(
            filterIndexingQuery(builder, operation, filter),
          );
          if (index) {
            expect(plan).toMatch(new RegExp([index].flat().join('|')));
            expect(plan).not.toContain(tableScan);
            expect(plan).toMatch(
              profile === 'sqlite'
                ? /SEARCH .* USING (?:COVERING )?INDEX/
                : /Index Cond:/,
            );
          } else {
            expect(plan).toContain(tableScan);
          }
          if (!ids) return;
          if (operation === 'find')
            expect(
              (await collection.find(filter)).map(({ _id }) => _id).sort(),
            ).toEqual(ids);
          if (operation === 'findOne') {
            const found = await collection.findOne(filter);
            if (ids.length) expect(ids).toContain(found?._id);
            else expect(found).toBeNull();
          }
          if (operation === 'countDocuments')
            expect(Number(await collection.countDocuments(filter))).toBe(
              ids.length,
            );
        },
      );
    });

    describe('batch writes by ID', () => {
      it.each([
        {
          name: 'replacement',
          sql: (builder: PongoCollectionSQLBuilder) =>
            builder.replaceMany([{ _id: '4999', k: 42 }]),
        },
        {
          name: 'versioned replacement',
          sql: (builder: PongoCollectionSQLBuilder) =>
            builder.replaceMany([{ _id: '4999', _version: 1n, k: 42 }]),
        },
        {
          name: 'deletion',
          sql: (builder: PongoCollectionSQLBuilder) =>
            builder.deleteManyByIds([{ _id: '4999' }]),
        },
        {
          name: 'versioned deletion',
          sql: (builder: PongoCollectionSQLBuilder) =>
            builder.deleteManyByIds([{ _id: '4999', _version: 1n }]),
        },
      ])('uses the primary key for $name', async ({ sql }) => {
        const plan = await planFor(sql(fixture.builder));
        expect(plan).toContain(primaryKey);
        expect(plan).not.toContain(fixture.tableScan);
      });
    });

    describe('sorting and pagination', () => {
      it('uses the primary key for metadata sorting', async () => {
        const options = { sort: { _id: 1 as const }, skip: 2, limit: 2 };
        const plan = await planFor(fixture.builder.find({}, options));
        expect(plan).toContain(primaryKey);
        expect(plan).not.toContain(fixture.sort);
        expect(
          (await fixture.collection.find({}, options)).map(({ _id }) => _id),
        ).toEqual(['10', '100']);
      });

      it.each([
        { direction: 1 as const, skip: 2, ids: ['0', '1'] },
        { direction: -1 as const, skip: 1, ids: ['4999', '4998'] },
      ])(
        'returns the requested numeric page when sorting $direction',
        async ({ direction, skip, ids }) => {
          const options = { sort: { a: direction }, skip, limit: 2 };
          const plan = await planFor(fixture.builder.find({}, options));
          if (profile === 'sqlite' || profile === 'postgresValue') {
            expect(plan).toContain(`${tableName}_a_idx`);
            expect(plan).not.toContain(fixture.sort);
          } else {
            expect(plan).toContain(fixture.sort);
          }
          expect(
            (await fixture.collection.find({}, options)).map(({ _id }) => _id),
          ).toEqual(ids);
        },
      );
    });
  });
};
