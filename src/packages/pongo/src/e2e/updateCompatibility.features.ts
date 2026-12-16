import { DataError, DumboError } from '@event-driven-io/dumbo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaybePromise, PongoCollection, PongoUpdate } from '../core';
import { PongoError } from '../core';
import { standardDocuments } from './filterCompatibility.cases';
import {
  arrayPaddingCases,
  bigintDocument,
  bigintUpdateCases,
  conflictingUpdateCases,
  forgedValueUpdateCases,
  incrementedNumberDocument,
  incrementedNumberFilterCases,
  knownDifferenceUpdateCases,
  limitRejectedUpdateCases,
  positionalUpdateCases,
  updateCases,
  updateDocument,
  type UpdateDocument,
} from './updateCompatibility.cases';

export type UpdateCompatibilityFactory = () => MaybePromise<{
  collection: PongoCollection<UpdateDocument>;
  close: () => Promise<void>;
}>;

export type UpdateReference = (
  document: UpdateDocument,
  update: PongoUpdate<UpdateDocument>,
) => Promise<Omit<UpdateDocument, '_id'>>;

export const testUpdateCompatibility = (
  factory: UpdateCompatibilityFactory,
  options: { reference?: UpdateReference } = {},
) => {
  describe('update operator features', () => {
    let fixture: Awaited<ReturnType<UpdateCompatibilityFactory>>;

    beforeAll(async () => {
      fixture = await factory();
    });

    afterAll(async () => {
      await fixture?.close();
    });

    const updated = async (
      update: PongoUpdate<UpdateDocument>,
      document: UpdateDocument = updateDocument(),
    ) => {
      await fixture.collection.deleteMany({});
      await fixture.collection.insertOne(document);
      await fixture.collection.updateOne({ _id: document._id }, update);
      return storedDocument();
    };

    const storedDocument = async () => {
      const stored = await fixture.collection.findOne({
        _id: updateDocument()._id,
      });
      const { _id, _version, ...fields } = stored!;
      return fields;
    };

    const { _id, ...original } = updateDocument();

    it.each([...updateCases, ...positionalUpdateCases])(
      '$name',
      async ({ update, expected }) => {
        if (options.reference)
          expect(await options.reference(updateDocument(), update)).toEqual(
            expected,
          );
        expect(await updated(update)).toEqual(expected);
      },
    );

    describe('objects that look like SQL in updates', () => {
      it.each(forgedValueUpdateCases)('$name', async ({ update, expected }) => {
        const [document, ...others] = standardDocuments();
        if (options.reference)
          expect(await options.reference(document!, update)).toEqual(expected);
        await fixture.collection.deleteMany({});
        await fixture.collection.insertMany(standardDocuments());

        await fixture.collection.updateOne({ _id: document!._id }, update);

        expect(await storedDocument()).toEqual(expected);
        const stored = await fixture.collection.find({
          _id: { $ne: document!._id },
        });
        expect(
          stored
            .map(({ _version, ...fields }) => fields)
            .sort((a, b) => a._id.localeCompare(b._id)),
        ).toEqual(others);
      });
    });

    const givenStandardCollection = async (items: unknown[] = []) => {
      const [document, ...others] = standardDocuments();
      const first = { ...document!, items };
      await fixture.collection.deleteMany({});
      await fixture.collection.insertMany([first, ...others]);
      return { first, others };
    };

    const otherDocuments = async () =>
      (await fixture.collection.find({ _id: { $ne: '1' } }))
        .map(({ _version, ...fields }) => fields)
        .sort((a, b) => a._id.localeCompare(b._id));

    describe('padding arrays', () => {
      it.each(arrayPaddingCases)(
        '$name',
        async ({ items, update, expectedItems }) => {
          const { first, others } = await givenStandardCollection(items);
          const { _id, ...expected } = { ...first, items: expectedItems };
          if (options.reference)
            expect(await options.reference(first, update)).toEqual(expected);

          await fixture.collection.updateOne({ _id: first._id }, update);

          expect(await storedDocument()).toEqual(expected);
          expect(await otherDocuments()).toEqual(others);
        },
      );
    });

    describe("rejected by Pongo's limits", () => {
      it.each(limitRejectedUpdateCases)(
        '$name',
        async ({ update, message }) => {
          const { first, others } = await givenStandardCollection();
          const { _id, ...unchanged } = first;

          await expect(
            fixture.collection.updateOne({ _id: first._id }, update),
          ).rejects.toSatisfy(
            (error) =>
              error instanceof DataError &&
              DumboError.isInstanceOf(error, { code: 'DMB_ERR_DATA' }) &&
              error.message === message,
          );

          expect(await storedDocument()).toEqual(unchanged);
          expect(await otherDocuments()).toEqual(others);
        },
      );
    });

    describe('rejected conflicting updates', () => {
      it.each(conflictingUpdateCases)('$name', async ({ update }) => {
        if (options.reference)
          await expect(
            options.reference(updateDocument(), update),
          ).rejects.toThrow();
        await fixture.collection.deleteMany({});
        await fixture.collection.insertOne(updateDocument());
        await expect(
          fixture.collection.updateOne({ _id: updateDocument()._id }, update),
        ).rejects.toThrow(PongoError);
        expect(await storedDocument()).toEqual(original);
      });
    });

    describe('known differences from MongoDB: rejected there, unchanged here', () => {
      it.each(knownDifferenceUpdateCases)('$name', async ({ update }) => {
        if (options.reference)
          await expect(
            options.reference(updateDocument(), update),
          ).rejects.toThrow();
        expect(await updated(update)).toEqual(original);
      });
    });

    describe('filters find numbers changed by increments', () => {
      it.each(incrementedNumberFilterCases)(
        '$name',
        async ({ filter, found }) => {
          await updated({ $inc: { count: 1.5 } }, incrementedNumberDocument());
          const match = await fixture.collection.findOne({
            _id: incrementedNumberDocument()._id,
            ...filter,
          });
          expect(match !== null).toBe(found);
        },
      );
    });

    describe('bigint increments, stored as text', () => {
      it.each(bigintUpdateCases)('$name', async ({ update, expected }) => {
        expect(await updated(update, bigintDocument())).toEqual(expected);
      });
    });
  });
};
