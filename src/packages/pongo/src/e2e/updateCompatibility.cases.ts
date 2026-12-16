import type { PongoFilter, PongoUpdate } from '../core';
import {
  forgedSubquery,
  pathOf101Parts,
  pathWith9NumericParts,
  tooManyNumericPartsMessage,
  tooManyPartsMessage,
} from './filterCompatibility.cases';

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
  entries: [{ n: 1 }, { n: 2 }],
  keyed: { '0': 1 },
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

export const positionalUpdateCases: UpdateCase[] = [
  {
    name: 'sets an array element by position',
    update: { $set: { 'tags.0': 'q' } },
    expected: changed((d) => {
      d.tags = ['q'];
    }),
  },
  {
    name: 'sets a field inside an array element',
    update: { $set: { 'entries.1.n': 5 } },
    expected: changed((d) => {
      d.entries = [{ n: 1 }, { n: 5 }];
    }),
  },
  {
    name: 'increments a number inside an array element',
    update: { $inc: { 'entries.0.n': 1 } },
    expected: changed((d) => {
      d.entries = [{ n: 2 }, { n: 2 }];
    }),
  },
  {
    name: 'pushes onto a missing array inside an array element',
    update: { $push: { 'entries.0.list': 1 } },
    expected: changed((d) => {
      d.entries = [{ n: 1, list: [1] }, { n: 2 }];
    }),
  },
  {
    name: 'sets a numeric key on an object',
    update: { $set: { 'keyed.0': 2, 'keyed.1': 3 } },
    expected: changed((d) => {
      d.keyed = { '0': 2, '1': 3 };
    }),
  },
  {
    name: 'unsets an array element by setting it to null',
    update: { $unset: { 'tags.0': '' } },
    expected: changed((d) => {
      d.tags = [null];
    }),
  },
  {
    name: 'creates an element past the end of an array when setting a field in it',
    update: { $set: { 'entries.3.n': 7 } },
    expected: changed((d) => {
      d.entries = [{ n: 1 }, { n: 2 }, null, { n: 7 }];
    }),
  },
  {
    name: 'pads an array with nulls when setting past its end',
    update: { $set: { 'tags.2': 'q' } },
    expected: changed((d) => {
      d.tags = ['x', null, 'q'];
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

export const forgedValueUpdateCases: UpdateCase[] = [
  {
    name: 'stores an object that looks like an SQL subquery in $set as plain data',
    update: { $set: { name: forgedSubquery } },
    expected: { name: forgedSubquery, count: 1, tags: ['x'], items: [] },
  },
  {
    name: 'pushes an object that looks like an SQL subquery as plain data',
    update: { $push: { tags: forgedSubquery } },
    expected: { name: 'a', count: 1, tags: ['x', forgedSubquery], items: [] },
  },
];

export const bigintDocument = (): UpdateDocument => ({
  _id: '1',
  big: 10n,
  count: 1,
  text: 'hello',
});

export const bigintUpdateCases: UpdateCase[] = [
  {
    name: 'adds a bigint to a stored bigint',
    update: { $inc: { big: 5n } },
    expected: { big: '15', count: 1, text: 'hello' },
  },
  {
    name: 'adds a bigint to a whole number',
    update: { $inc: { count: 5n } },
    expected: { big: '10', count: '6', text: 'hello' },
  },
  {
    name: 'starts a missing field at the bigint',
    update: { $inc: { missing: 5n, 'created.deeper': 5n } },
    expected: {
      big: '10',
      count: 1,
      text: 'hello',
      missing: '5',
      created: { deeper: '5' },
    },
  },
  {
    name: 'keeps text that is not a whole number',
    update: { $inc: { text: 5n } },
    expected: { big: '10', count: 1, text: 'hello' },
  },
];

export const incrementedNumberDocument = (): UpdateDocument => ({
  _id: '1',
  count: 1.5,
});

export type IncrementedNumberFilterCase = {
  name: string;
  filter: PongoFilter<UpdateDocument>;
  found: boolean;
};

export const incrementedNumberFilterCases: IncrementedNumberFilterCase[] = [
  { name: 'equality', filter: { count: 3 }, found: true },
  { name: 'membership', filter: { count: { $in: [3, 7] } }, found: true },
  {
    name: 'membership with many values',
    filter: {
      count: { $in: [3, ...Array.from({ length: 10 }, (_, i) => i + 100)] },
    },
    found: true,
  },
  { name: 'exclusion', filter: { count: { $nin: [3, 7] } }, found: false },
  { name: 'not equal', filter: { count: { $ne: 3 } }, found: false },
  { name: 'range', filter: { count: { $gte: 3, $lt: 4 } }, found: true },
];

export type ArrayPaddingCase = {
  name: string;
  items: unknown[];
  update: PongoUpdate<UpdateDocument>;
  expectedItems: unknown[];
};

const nulls = (count: number): null[] =>
  Array.from({ length: count }, () => null);

export const arrayPaddingCases: ArrayPaddingCase[] = [
  {
    name: 'pads an empty array with nulls past 499 elements',
    items: [],
    update: { $set: { 'items.500': 1 } },
    expectedItems: [...nulls(500), 1],
  },
  {
    name: 'keeps numbers, text, objects and arrays already in the array when padding it',
    items: [1, 'a', { x: 1 }, [2]],
    update: { $set: { 'items.6': 9 } },
    expectedItems: [1, 'a', { x: 1 }, [2], null, null, 9],
  },
  {
    name: 'keeps true, false and null already in the array when padding it',
    items: [true, false, null],
    update: { $set: { 'items.4': 1 } },
    expectedItems: [true, false, null, null, 1],
  },
  {
    name: 'sets an element inside an array without padding it',
    items: [1, 2, 3],
    update: { $set: { 'items.1': 9 } },
    expectedItems: [1, 9, 3],
  },
  {
    name: 'pads an empty array up to position 1,500,000',
    items: [],
    update: { $set: { 'items.1500000': 1 } },
    expectedItems: [...nulls(1_500_000), 1],
  },
];

export type LimitRejectedUpdateCase = {
  name: string;
  update: PongoUpdate<UpdateDocument>;
  message: string;
};

const arrayPositionMessage = (position: number) =>
  `Array position ${position} is above the limit of 1500000`;

export const limitRejectedUpdateCases: LimitRejectedUpdateCase[] = [
  ...(
    [
      ['more than 100 parts', pathOf101Parts, tooManyPartsMessage],
      [
        'more than 8 numeric parts',
        pathWith9NumericParts,
        tooManyNumericPartsMessage,
      ],
    ] as const
  ).flatMap(([limit, path, message]): LimitRejectedUpdateCase[] => [
    {
      name: `refuses $set on a field path with ${limit}`,
      update: { $set: { [path]: 1 } },
      message,
    },
    {
      name: `refuses $inc on a field path with ${limit}`,
      update: { $inc: { [path]: 1 } },
      message,
    },
    {
      name: `refuses $unset on a field path with ${limit}`,
      update: { $unset: { [path]: '' as const } },
      message,
    },
    {
      name: `refuses $push on a field path with ${limit}`,
      update: { $push: { [path]: 1 } },
      message,
    },
  ]),
  {
    name: 'refuses to pad an array past position 1,500,000',
    update: { $set: { 'items.1500001': 1 } },
    message: arrayPositionMessage(1_500_001),
  },
  {
    name: 'refuses to pad an array to position 50,000,000',
    update: { $set: { 'items.50000000': 1 } },
    message: arrayPositionMessage(50_000_000),
  },
];
