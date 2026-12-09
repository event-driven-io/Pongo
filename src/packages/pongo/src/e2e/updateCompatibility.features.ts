import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaybePromise, PongoCollection, PongoUpdate } from '../core';
import { PongoError } from '../core';
import {
  conflictingUpdateCases,
  knownDifferenceUpdateCases,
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

    const updated = async (update: PongoUpdate<UpdateDocument>) => {
      const document = updateDocument();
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

    it.each(updateCases)('$name', async ({ update, expected }) => {
      if (options.reference)
        expect(await options.reference(updateDocument(), update)).toEqual(
          expected,
        );
      expect(await updated(update)).toEqual(expected);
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
  });
};
