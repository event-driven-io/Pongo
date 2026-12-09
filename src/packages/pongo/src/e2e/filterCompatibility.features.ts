import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaybePromise, PongoCollection, PongoFilter } from '../core';
import {
  filterCases,
  filterDocuments,
  knownDifferenceCases,
  positionalFilterCases,
  traversalFilterCases,
  type FilterDocument,
} from './filterCompatibility.cases';

export type FilterCompatibilityFactory = () => MaybePromise<{
  collection: PongoCollection<FilterDocument>;
  close: () => Promise<void>;
}>;

export const testFilterCompatibility = (
  factory: FilterCompatibilityFactory,
  options: {
    positionalPaths?: boolean;
    reference?: (filter: PongoFilter<FilterDocument>) => Promise<number[]>;
  } = {},
) => {
  describe('filter matching features', () => {
    let fixture: Awaited<ReturnType<FilterCompatibilityFactory>>;

    beforeAll(async () => {
      fixture = await factory();
      await fixture.collection.insertMany(structuredClone(filterDocuments));
    });

    afterAll(async () => {
      await fixture?.close();
    });

    const assertMatches = async (
      filter: PongoFilter<FilterDocument>,
      expected: number[],
    ) => {
      if (options.reference) {
        const reference = await options.reference(filter);
        expect(reference).toEqual(expected);
        expected = reference;
      }
      expect(
        (await fixture.collection.find(filter))
          .map(({ k }) => k)
          .sort((a, b) => a - b),
      ).toEqual(expected);
      expect(Number(await fixture.collection.countDocuments(filter))).toBe(
        expected.length,
      );
    };

    it.each(filterCases)('$name', async ({ filter, expected }) => {
      await assertMatches(filter, expected);
    });

    describe('known differences from MongoDB', () => {
      it.each(knownDifferenceCases)(
        '$name',
        async ({ filter, expected, mongoDB }) => {
          if (options.reference) {
            expect(await options.reference(filter)).toEqual(mongoDB);
          }
          expect(
            (await fixture.collection.find(filter))
              .map(({ k }) => k)
              .sort((a, b) => a - b),
          ).toEqual(expected);
        },
      );
    });

    describe.each(['updateMany', 'deleteMany'] as const)(
      '%s matching',
      (operation) => {
        it.each(traversalFilterCases)('$name', async ({ filter, expected }) => {
          const { collection } = fixture;
          const ids = expected.map(String).sort();
          try {
            if (operation === 'updateMany') {
              const result = await collection.updateMany(filter, {
                $set: { k: 42 },
              });
              expect(Number(result.matchedCount)).toBe(expected.length);
              expect(
                (await collection.find({ k: 42 })).map(({ _id }) => _id).sort(),
              ).toEqual(ids);
            } else {
              const result = await collection.deleteMany(filter);
              expect(Number(result.deletedCount)).toBe(expected.length);
              expect(
                (await collection.find({})).map(({ _id }) => _id).sort(),
              ).toEqual(
                filterDocuments
                  .map(({ _id }) => _id)
                  .filter((id) => !ids.includes(id))
                  .sort(),
              );
            }
          } finally {
            await collection.deleteMany({});
            await collection.insertMany(structuredClone(filterDocuments));
          }
        });
      },
    );

    if (options.positionalPaths) {
      describe('positional paths', () => {
        it.each(positionalFilterCases)(
          'matches positional filter $filter',
          async ({ filter, expected }) => {
            await assertMatches(filter, expected);
          },
        );
      });
    }
  });
};
