import type { PongoUpdate } from '../core';

export type UpdateDocument = { _id: string } & Record<string, unknown>;

export type UpdateCase = {
  name: string;
  update: PongoUpdate<UpdateDocument>;
  expected: Omit<UpdateDocument, '_id'>;
};

export type RejectedUpdateCase = {
  name: string;
  update: PongoUpdate<UpdateDocument>;
};

export const updateDocument = (): UpdateDocument => ({
  _id: '1',
  name: 'a',
  count: 1,
  text: 'hello',
  nothing: null,
  tags: ['x'],
  nested: { count: 2, tags: ['y'], text: 'n' },
  'odd-key': 5,
});

const { _id, ...original } = updateDocument();

const changed = (
  change: (document: Omit<UpdateDocument, '_id'>) => void,
): Omit<UpdateDocument, '_id'> => {
  const document = structuredClone(original);
  change(document);
  return document;
};

const nestedOf = (document: Omit<UpdateDocument, '_id'>) =>
  document.nested as Record<string, unknown>;

export const updateCases: UpdateCase[] = [
  {
    name: 'sets top-level fields',
    update: { $set: { name: 'b', extra: 1 } },
    expected: changed((d) => {
      d.name = 'b';
      d.extra = 1;
    }),
  },
  {
    name: 'replaces an embedded document instead of merging it',
    update: { $set: { nested: { other: 1 } } },
    expected: changed((d) => {
      d.nested = { other: 1 };
    }),
  },
  {
    name: 'sets a field to null',
    update: { $set: { name: null } },
    expected: changed((d) => {
      d.name = null;
    }),
  },
  {
    name: 'sets a nested field through a dotted path',
    update: { $set: { 'nested.count': 9 } },
    expected: changed((d) => {
      nestedOf(d).count = 9;
    }),
  },
  {
    name: 'creates missing parents when setting a dotted path',
    update: { $set: { 'created.deeper.value': 1 } },
    expected: changed((d) => {
      d.created = { deeper: { value: 1 } };
    }),
  },
  {
    name: 'creates a shared missing parent for several dotted paths',
    update: { $set: { 'created.a': 1, 'created.b': 2 } },
    expected: changed((d) => {
      d.created = { a: 1, b: 2 };
    }),
  },
  {
    name: 'unsets a top-level field',
    update: { $unset: { name: '' } },
    expected: changed((d) => {
      delete d.name;
    }),
  },
  {
    name: 'unsets a nested field',
    update: { $unset: { 'nested.count': '' } },
    expected: changed((d) => {
      delete nestedOf(d).count;
    }),
  },
  {
    name: 'ignores unsetting a missing field',
    update: { $unset: { missing: '', 'text.inner': '' } },
    expected: changed(() => {}),
  },
  {
    name: 'sets and unsets fields in one update',
    update: { $set: { name: 'b' }, $unset: { text: '' } },
    expected: changed((d) => {
      d.name = 'b';
      delete d.text;
    }),
  },
  {
    name: 'increments a number',
    update: { $inc: { count: 2 } },
    expected: changed((d) => {
      d.count = 3;
    }),
  },
  {
    name: 'increments by a fraction and by a negative number',
    update: { $inc: { count: 1.5, 'nested.count': -3 } },
    expected: changed((d) => {
      d.count = 2.5;
      nestedOf(d).count = -1;
    }),
  },
  {
    name: 'increments a field with a dash in its name',
    update: { $inc: { 'odd-key': 1 } },
    expected: changed((d) => {
      d['odd-key'] = 6;
    }),
  },
  {
    name: 'starts a missing field at the increment',
    update: { $inc: { missing: 4, 'created.deeper': 3 } },
    expected: changed((d) => {
      d.missing = 4;
      d.created = { deeper: 3 };
    }),
  },
  {
    name: 'pushes values onto arrays',
    update: { $push: { tags: 'z', 'nested.tags': { a: 1 } } },
    expected: changed((d) => {
      d.tags = ['x', 'z'];
      nestedOf(d).tags = ['y', { a: 1 }];
    }),
  },
  {
    name: 'pushes an array as one element',
    update: { $push: { tags: [1, 2] } },
    expected: changed((d) => {
      d.tags = ['x', [1, 2]];
    }),
  },
  {
    name: 'starts a missing array with the pushed value',
    update: { $push: { missing: 1, 'created.list': 'w' } },
    expected: changed((d) => {
      d.missing = [1];
      d.created = { list: ['w'] };
    }),
  },
  {
    name: 'applies every operator in one update',
    update: {
      $set: { name: 'c' },
      $unset: { text: '' },
      $inc: { count: 1 },
      $push: { tags: 'z' },
    },
    expected: changed((d) => {
      d.name = 'c';
      delete d.text;
      d.count = 2;
      d.tags = ['x', 'z'];
    }),
  },
];

export const conflictingUpdateCases: RejectedUpdateCase[] = [
  {
    name: 'setting and incrementing the same field',
    update: { $set: { count: 100 }, $inc: { count: 1 } },
  },
  {
    name: 'setting and pushing to the same field',
    update: { $set: { tags: ['s'] }, $push: { tags: 'z' } },
  },
  {
    name: 'setting and unsetting the same field',
    update: { $set: { name: 'b' }, $unset: { name: '' } },
  },
  {
    name: 'setting a parent and incrementing its child',
    update: { $set: { nested: {} }, $inc: { 'nested.count': 1 } },
  },
];

export const knownDifferenceUpdateCases: RejectedUpdateCase[] = [
  { name: 'pushing onto a number', update: { $push: { count: 1 } } },
  { name: 'pushing onto a string', update: { $push: { text: 'q' } } },
  { name: 'pushing onto null', update: { $push: { nothing: 'q' } } },
  { name: 'incrementing a string', update: { $inc: { text: 1 } } },
  { name: 'incrementing null', update: { $inc: { nothing: 1 } } },
  {
    name: 'setting a field inside a number',
    update: { $set: { 'count.inner': 1 } },
  },
  {
    name: 'incrementing a field inside a string',
    update: { $inc: { 'text.inner': 1 } },
  },
];
