import { DataError, DumboError } from '@event-driven-io/dumbo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaybePromise, PongoCollection, PongoFilter } from '../core';
import {
  filterCases,
  knownDifferenceCases,
  limitRejectedFilterCases,
  positionalFilterCases,
  standardDocuments,
  traversalFilterCases,
  type FilterCase,
  type FilterDatabase,
  type FilterDocument,
} from './filterCompatibility.cases';

export type FilterCompatibilityFactory = () => MaybePromise<{
  collection: PongoCollection<FilterDocument>;
  close: () => Promise<void>;
}>;

export type FilterReference = (
  documents: FilterDocument[],
  filter: PongoFilter<FilterDocument>,
) => Promise<string[]>;

const idsOf = (documents: { _id: string }[]) =>
  documents.map(({ _id }) => _id).sort();

export const testFilterCompatibility = (
  factory: FilterCompatibilityFactory,
  options: {
    database: FilterDatabase;
    positionalPaths?: boolean;
    reference?: FilterReference;
  },
) => {
  describe('filter matching features', () => {
    let fixture: Awaited<ReturnType<FilterCompatibilityFactory>>;

    beforeAll(async () => {
      fixture = await factory();
    });

    afterAll(async () => {
      await fixture?.close();
    });

    const given = async (documents: FilterDocument[]) => {
      await fixture.collection.deleteMany({});
      if (documents.length)
        await fixture.collection.insertMany(structuredClone(documents));
    };

    const assertMatches = async ({
      documents,
      filter,
      matches,
    }: Omit<FilterCase, 'name'>) => {
      if (options.reference)
        expect(await options.reference(documents, filter)).toEqual(matches);
      await given(documents);
      expect(idsOf(await fixture.collection.find(filter))).toEqual(matches);
      expect(Number(await fixture.collection.countDocuments(filter))).toBe(
        matches.length,
      );
    };

    it.each(filterCases)('$name', assertMatches);

    describe('known differences from MongoDB', () => {
      it.each(knownDifferenceCases)(
        '$name',
        async ({ documents, filter, matches, mongoDB, database }) => {
          if (options.reference)
            expect(await options.reference(documents, filter)).toEqual(mongoDB);
          await given(documents);
          expect(idsOf(await fixture.collection.find(filter))).toEqual(
            database === undefined || database === options.database
              ? matches
              : mongoDB,
          );
        },
      );
    });

    describe('updateMany matching', () => {
      it.each(traversalFilterCases)(
        '$name',
        async ({ documents, filter, matches }) => {
          await given(documents);
          const result = await fixture.collection.updateMany(filter, {
            $set: { updated: true },
          });
          expect(Number(result.matchedCount)).toBe(matches.length);
          expect(
            idsOf(await fixture.collection.find({ updated: true })),
          ).toEqual(matches);
        },
      );
    });

    describe('deleteMany matching', () => {
      it.each(traversalFilterCases)(
        '$name',
        async ({ documents, filter, matches }) => {
          await given(documents);
          const result = await fixture.collection.deleteMany(filter);
          expect(Number(result.deletedCount)).toBe(matches.length);
          expect(idsOf(await fixture.collection.find({}))).toEqual(
            idsOf(documents).filter((id) => !matches.includes(id)),
          );
        },
      );
    });

    describe("rejected by Pongo's limits", () => {
      it.each(limitRejectedFilterCases)(
        '$name',
        async ({ filter, message }) => {
          await given(standardDocuments());
          await expect(fixture.collection.find(filter)).rejects.toSatisfy(
            (error) =>
              error instanceof DataError &&
              DumboError.isInstanceOf(error, { code: 'DMB_ERR_DATA' }) &&
              error.message === message,
          );
        },
      );
    });

    if (options.positionalPaths) {
      describe('positional paths', () => {
        it.each(positionalFilterCases)(
          'matches positional filter $filter',
          assertMatches,
        );
      });
    }
  });
};
