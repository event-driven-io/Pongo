import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaybePromise, PongoCollection, PongoFilter } from '../core';
import {
  filterCases,
  filterDocuments,
  positionalFilterCases,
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
    };

    it.each(filterCases)('$name', async ({ filter, expected }) => {
      await assertMatches(filter, expected);
    });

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
