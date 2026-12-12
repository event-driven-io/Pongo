import { DumboError } from '@event-driven-io/dumbo';
import type { Document } from 'mongodb';
import assert from 'node:assert';
import { describe, it } from 'vitest';
import type { CollectionOperationOptions, PongoCollection } from '../core';
import type { Db as ShimDb } from '../shim';
import { Collection } from './mongoCollection';

const notImplementedCollection = () =>
  new Collection<Document>({} as ShimDb, {} as PongoCollection<Document>);

const assertNotImplementedError = (error: unknown): void => {
  if (!DumboError.isInstanceOf(error)) {
    assert.fail(`Expected a DumboError, got: ${String(error)}`);
  }

  assert.equal(error.errorType, 'NotImplementedError');
  assert.equal(error.errorCode, 501);
  assert.equal(error.message, 'Method not implemented.');
};

type SyncMember = {
  name: string;
  invoke: (collection: Collection<Document>) => unknown;
};

type AsyncMember = {
  name: string;
  invoke: (collection: Collection<Document>) => Promise<unknown>;
};

const settersAndSyncMembers: SyncMember[] = [
  {
    name: 'set hint',
    invoke: (collection) => {
      collection.hint = undefined;
    },
  },
  { name: 'listIndexes', invoke: (collection) => collection.listIndexes() },
  { name: 'watch', invoke: (collection) => collection.watch() },
  {
    name: 'initializeUnorderedBulkOp',
    invoke: (collection) => collection.initializeUnorderedBulkOp(),
  },
  {
    name: 'initializeOrderedBulkOp',
    invoke: (collection) => collection.initializeOrderedBulkOp(),
  },
  {
    name: 'listSearchIndexes',
    invoke: (collection) => collection.listSearchIndexes(),
  },
];

const promiseReturningMembers: AsyncMember[] = [
  { name: 'bulkWrite', invoke: (collection) => collection.bulkWrite([]) },
  { name: 'options', invoke: (collection) => collection.options() },
  { name: 'isCapped', invoke: (collection) => collection.isCapped() },
  {
    name: 'createIndex',
    invoke: (collection) => collection.createIndex('name'),
  },
  {
    name: 'createIndexes',
    invoke: (collection) => collection.createIndexes([]),
  },
  { name: 'dropIndex', invoke: (collection) => collection.dropIndex('name') },
  { name: 'dropIndexes', invoke: (collection) => collection.dropIndexes() },
  {
    name: 'indexExists',
    invoke: (collection) => collection.indexExists('name'),
  },
  {
    name: 'indexInformation',
    invoke: (collection) => collection.indexInformation(),
  },
  { name: 'distinct', invoke: (collection) => collection.distinct('_id') },
  { name: 'indexes', invoke: (collection) => collection.indexes() },
  {
    name: 'createSearchIndex',
    invoke: (collection) => collection.createSearchIndex({ definition: {} }),
  },
  {
    name: 'createSearchIndexes',
    invoke: (collection) => collection.createSearchIndexes([]),
  },
  {
    name: 'dropSearchIndex',
    invoke: (collection) => collection.dropSearchIndex('name'),
  },
  {
    name: 'updateSearchIndex',
    invoke: (collection) => collection.updateSearchIndex('name', {}),
  },
];

describe('Mongo Collection shim unsupported members', () => {
  describe('setters and synchronously returning members', () => {
    for (const { name, invoke } of settersAndSyncMembers) {
      it(`${name} throws NotImplementedError`, () => {
        let thrown: unknown = undefined;

        try {
          invoke(notImplementedCollection());
        } catch (error) {
          thrown = error;
        }

        assertNotImplementedError(thrown);
      });
    }
  });

  describe('members declared to return a Promise', () => {
    for (const { name, invoke } of promiseReturningMembers) {
      it(`${name} throws NotImplementedError`, async () => {
        let thrown: unknown = undefined;

        try {
          await invoke(notImplementedCollection());
        } catch (error) {
          thrown = error;
        }

        assertNotImplementedError(thrown);
      });
    }
  });
});

describe('Mongo Collection shim operation options', () => {
  type User = { _id?: string; age: number };

  const recordingCollection = () => {
    const received: unknown[] = [];
    const record =
      (result: unknown) =>
      (...args: unknown[]) => {
        received.push(args[args.length - 1]);
        return Promise.resolve(result);
      };

    const pongoCollection = {
      find: record([]),
      findOne: record(null),
      insertOne: record({ acknowledged: true, insertedId: 'user-1' }),
      updateOne: record({
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      }),
      deleteOne: record({ acknowledged: true, deletedCount: 0 }),
      countDocuments: record(0),
      aggregate: record([]),
    } as unknown as PongoCollection<User>;

    return {
      collection: new Collection<User>({} as ShimDb, pongoCollection),
      received,
    };
  };

  const signal = new AbortController().signal;

  const operations: [
    string,
    (
      collection: Collection<User>,
      options: { timeoutMS: number; signal: AbortSignal },
    ) => Promise<unknown>,
  ][] = [
    [
      'find',
      (collection, options) =>
        collection.find({ age: { $gte: 40 } }, options).toArray(),
    ],
    [
      'findOne',
      (collection, options) => collection.findOne({ age: 40 }, options),
    ],
    [
      'insertOne',
      (collection, options) => collection.insertOne({ age: 40 }, options),
    ],
    [
      'updateOne',
      (collection, options) =>
        collection.updateOne({ age: 40 }, { $set: { age: 41 } }, options),
    ],
    [
      'deleteOne',
      (collection, options) => collection.deleteOne({ age: 40 }, options),
    ],
    [
      'countDocuments',
      (collection, options) => collection.countDocuments({}, options),
    ],
    [
      'aggregate',
      (collection, options) =>
        collection.aggregate([{ $match: { age: 40 } }], options).toArray(),
    ],
  ];

  for (const [name, operation] of operations) {
    it(`${name} passes timeoutMS and signal to Pongo as timeoutMS and abort`, async () => {
      const { collection, received } = recordingCollection();

      await operation(collection, { timeoutMS: 50, signal });

      const [options] = received as CollectionOperationOptions[];
      assert.strictEqual(received.length, 1);
      assert.strictEqual(options?.timeoutMS, 50);
      assert.deepStrictEqual(options?.abort, { signal });
    });
  }
});

describe('Mongo Collection shim numeric results', () => {
  type User = { _id?: string; age: number };

  for (const [count, expected] of [
    [0, 0],
    [3, 3],
    [0n, 0],
    [3n, 3],
    [9007199254740991n, 9007199254740991],
    [9007199254740993n, 9007199254740992],
  ] as const) {
    const value = `${count} (${typeof count})`;
    const nativeCollection = {
      countDocuments: () => Promise.resolve(count),
      updateOne: () =>
        Promise.resolve({
          acknowledged: true,
          matchedCount: count,
          modifiedCount: count,
          upsertedCount: 0,
          upsertedId: null,
        }),
      replaceOne: () =>
        Promise.resolve({
          acknowledged: true,
          matchedCount: count,
          modifiedCount: count,
          upsertedCount: 0,
          upsertedId: null,
        }),
      deleteOne: () =>
        Promise.resolve({
          acknowledged: true,
          deletedCount: count,
        }),
    } as unknown as PongoCollection<User>;

    for (const name of [
      'countDocuments',
      'estimatedDocumentCount',
      'count',
    ] as const) {
      it(`${name} returns a number when Pongo returns ${value}`, async () => {
        const collection = new Collection<User>({} as ShimDb, nativeCollection);

        assert.strictEqual(await collection[name](), expected);
      });
    }

    for (const name of ['updateOne', 'replaceOne'] as const) {
      it(`${name} returns numeric write counts when Pongo returns ${value}`, async () => {
        const collection = new Collection<User>({} as ShimDb, nativeCollection);
        const result = await collection[name]({ _id: 'user-1' }, { age: 41 });

        assert.deepStrictEqual(result, {
          acknowledged: true,
          matchedCount: expected,
          modifiedCount: expected,
          upsertedCount: 0,
          upsertedId: null,
        });
      });
    }

    it(`deleteOne returns a numeric write count when Pongo returns ${value}`, async () => {
      const collection = new Collection<User>({} as ShimDb, nativeCollection);

      assert.deepStrictEqual(await collection.deleteOne({ _id: 'user-1' }), {
        acknowledged: true,
        deletedCount: expected,
      });
    });
  }

  for (const count of [0, 3]) {
    it(`deleteMany preserves the numeric count ${count} returned by Pongo`, async () => {
      const nativeCollection = {
        deleteMany: () =>
          Promise.resolve({ acknowledged: true, deletedCount: count }),
      } as unknown as PongoCollection<User>;
      const collection = new Collection<User>({} as ShimDb, nativeCollection);

      assert.deepStrictEqual(await collection.deleteMany({ _id: 'user-1' }), {
        acknowledged: true,
        deletedCount: count,
      });
    });
  }
});
