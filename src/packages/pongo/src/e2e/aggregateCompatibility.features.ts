import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  pongoSchema,
  type MaybePromise,
  type PongoAggregationStage,
  type PongoDb,
} from '../core';
import {
  aggregateCases,
  declaredIndexCases,
  indexedTargets,
  invalidPipelines,
  knownDifferenceCases,
  unsupportedPipelines,
  type AggregateCase,
  type AggregateDocument,
} from './aggregateCompatibility.cases';
import type { FilterDatabase } from './filterCompatibility.cases';

export type AggregateCompatibilityFactory = () => MaybePromise<{
  db: PongoDb;
  close: () => Promise<void>;
}>;

export type AggregateReference = (
  testCase: AggregateCase,
) => Promise<AggregateDocument[]>;

const isDocumentWithId = (value: unknown): value is { _id: string } =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { _id?: unknown })._id === 'string';

const byId = (left: { _id: string }, right: { _id: string }) =>
  left._id < right._id ? -1 : left._id > right._id ? 1 : 0;

const comparable = (
  value: unknown,
  options: { withVersions: boolean },
): unknown => {
  if (Array.isArray(value)) {
    const items = value.map((item) => comparable(item, options));
    return items.every(isDocumentWithId) ? items.sort(byId) : items;
  }
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => options.withVersions || key !== '_version')
        .map(([key, item]) => [key, comparable(item, options)]),
    );
  return value;
};

const comparableResults = (
  documents: AggregateDocument[],
  { ordered = false, withVersions = false } = {},
) => {
  const items = documents.map(
    (document) => comparable(document, { withVersions }) as AggregateDocument,
  );
  return ordered ? items : items.sort(byId);
};

export const testAggregateCompatibility = (
  factory: AggregateCompatibilityFactory,
  options: {
    database: FilterDatabase;
    reference?: AggregateReference;
  },
) => {
  describe('aggregation pipeline features', () => {
    let fixture: Awaited<ReturnType<AggregateCompatibilityFactory>>;

    beforeAll(async () => {
      fixture = await factory();
    });

    afterAll(async () => {
      await fixture?.close();
    });

    const given = async (collections: AggregateCase['collections']) => {
      for (const [name, documents] of Object.entries(collections)) {
        const collection = fixture.db.collection<AggregateDocument>(name);
        await collection.deleteMany({});
        if (documents.length)
          await collection.insertMany(structuredClone(documents));
      }
    };

    const aggregate = async ({
      collection,
      collections,
      pipeline,
    }: AggregateCase) => {
      await given(collections);
      return fixture.db
        .collection<AggregateDocument>(collection)
        .aggregate<AggregateDocument>(pipeline);
    };

    it.each(aggregateCases)('$name', async (testCase) => {
      const { results, ordered } = testCase;
      if (options.reference)
        expect(
          comparableResults(await options.reference(testCase), { ordered }),
        ).toEqual(comparableResults(results, { ordered }));

      expect(comparableResults(await aggregate(testCase), { ordered })).toEqual(
        comparableResults(results, { ordered }),
      );
    });

    describe('lookups through declared indexes', () => {
      beforeAll(() => {
        fixture.db.collection<AggregateDocument>(indexedTargets, {
          definition: pongoSchema.collection(indexedTargets, {
            indexes: {
              k: pongoSchema.index(`${indexedTargets}_k_idx`, 'k'),
              nestedK: pongoSchema.index(`${indexedTargets}_n_k_idx`, 'n.k'),
            },
          }),
        });
      });

      it.each(declaredIndexCases)('$name', async (testCase) => {
        const { results, ordered } = testCase;
        if (options.reference)
          expect(
            comparableResults(await options.reference(testCase), { ordered }),
          ).toEqual(comparableResults(results, { ordered }));

        expect(
          comparableResults(await aggregate(testCase), { ordered }),
        ).toEqual(comparableResults(results, { ordered }));
      });
    });

    describe('known differences from MongoDB', () => {
      it.each(knownDifferenceCases)('$name', async (testCase) => {
        const { results, mongoDB, database, ordered } = testCase;
        if (options.reference)
          expect(
            comparableResults(await options.reference(testCase), { ordered }),
          ).toEqual(comparableResults(mongoDB, { ordered }));

        expect(
          comparableResults(await aggregate(testCase), { ordered }),
        ).toEqual(
          comparableResults(database === options.database ? results : mongoDB, {
            ordered,
          }),
        );
      });
    });

    describe('unsupported stages', () => {
      it.each(unsupportedPipelines)(
        'fails with NotImplementedError for $name',
        async ({ pipeline }) => {
          const stage = Object.keys(pipeline[0] as object)[0]!;

          await expect(
            fixture.db
              .collection('customers')
              .aggregate(pipeline as PongoAggregationStage[]),
          ).rejects.toMatchObject({
            errorType: 'NotImplementedError',
            message: expect.stringContaining(stage) as string,
          });
        },
      );
    });

    describe('invalid stages', () => {
      it.each(invalidPipelines)(
        'fails like MongoDB for $name',
        async ({ name, pipeline, message }) => {
          if (options.reference)
            await expect(
              options.reference({
                name,
                collection: 'customers',
                collections: { customers: [] },
                pipeline: pipeline as PongoAggregationStage[],
                results: [],
              }),
            ).rejects.toMatchObject({ message });

          await expect(
            fixture.db
              .collection('customers')
              .aggregate(pipeline as PongoAggregationStage[]),
          ).rejects.toMatchObject({ errorType: 'PongoError', message });
        },
      );
    });

    it('returns versions of documents and joined documents as find does', async () => {
      await given({
        customers: [{ _id: 'c1', name: 'Anna' }],
        orders: [
          { _id: 'o1', customerId: 'c1' },
          { _id: 'o2', customerId: 'c1' },
        ],
      });
      const customers = fixture.db.collection<AggregateDocument>('customers');
      const orders = fixture.db.collection<AggregateDocument>('orders');
      await customers.updateOne({ _id: 'c1' }, { $set: { name: 'Ania' } });
      await orders.updateOne({ _id: 'o2' }, { $set: { status: 'paid' } });

      const results = await customers.aggregate<AggregateDocument>([
        {
          $lookup: {
            from: 'orders',
            localField: '_id',
            foreignField: 'customerId',
            as: 'orders',
          },
        },
      ]);

      expect(comparableResults(results, { withVersions: true })).toEqual(
        comparableResults(
          [
            {
              ...(await customers.findOne({ _id: 'c1' }))!,
              orders: await orders.find({}),
            },
          ],
          { withVersions: true },
        ),
      );
    });
  });
};
