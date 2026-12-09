import type { PongoFilter } from '../core';

export type FilterDocument = {
  _id: string;
  k: number;
  a?: number | string | null | number[];
  tags?: string[];
  arr?: number[];
  typed?: unknown;
  entries?: { name?: string; rank?: number | number[] }[];
  nestedArrays?: number | number[][];
  groups?: { entries: { rank: number }[] }[];
  timestamp?: Date | Date[];
  traversal?: unknown;
  scalarParents?: unknown;
  allValues?: unknown[];
  allTraversal?: unknown;
  lookalike?: unknown;
  numericKeys?: unknown;
  objects?: unknown;
};

export const filterDocuments: FilterDocument[] = [
  {
    _id: '1',
    k: 1,
    a: 5,
    tags: ['a', 'b'],
    typed: 1,
    traversal: [{ b: 1 }],
    scalarParents: [1],
    lookalike: '[5]',
    numericKeys: [{ '-1': Array.from({ length: 20 }, (_, i) => i) }, 10],
    allValues: [
      ...Array.from({ length: 20 }, (_, i) => i),
      null,
      'x',
      true,
      [1, 2],
      { v: 1 },
      new Date('2026-01-01T00:00:00.000Z'),
    ],
    allTraversal: [
      { a: Array.from({ length: 10 }, (_, i) => i) },
      { a: Array.from({ length: 10 }, (_, i) => i + 10) },
    ],
    timestamp: new Date('2026-01-01T00:00:00.000Z'),
    objects: [{ b: { c: 5 } }],
    entries: [
      { name: 'target', rank: 1 },
      { name: 'other', rank: 2 },
    ],
  },
  {
    _id: '2',
    k: 2,
    a: 10,
    tags: ['c'],
    typed: true,
    traversal: [{ b: null }],
    scalarParents: [null],
    lookalike: [5],
    numericKeys: [5, 10],
    timestamp: [new Date('2026-01-01T00:00:00.000Z')],
    objects: { b: { c: 5 } },
    entries: [{ name: 'target', rank: 2 }],
  },
  {
    _id: '3',
    k: 3,
    tags: [],
    typed: '1',
    scalarParents: [],
    lookalike: { v: 5 },
    objects: [{ b: [{ c: 5 }] }],
    entries: [{ name: 'multi', rank: [1, 2] }],
  },
  {
    _id: '4',
    k: 4,
    a: 'abc',
    tags: ['a'],
    arr: [1, 7, 12],
    typed: [true, 1],
    traversal: [{}],
    scalarParents: [{ b: null }],
    lookalike: '[malformed',
    objects: { b: { c: 6 } },
    entries: [{}],
  },
  {
    _id: '5',
    k: 5,
    a: null,
    arr: [3],
    typed: null,
    traversal: 5,
    scalarParents: 5,
    lookalike: null,
  },
  {
    _id: '6',
    k: 6,
    a: [5, 20],
    typed: [null, '1'],
    traversal: [[{ b: 1 }]],
    scalarParents: [{ b: 1 }],
    lookalike: '{"v":5}',
    nestedArrays: [[5, 20]],
    groups: [{ entries: [{ rank: 20 }] }],
  },
];

type FilterCase = {
  name: string;
  filter: PongoFilter<FilterDocument>;
  expected: number[];
};

export const traversalFilterCases: FilterCase[] = [
  {
    name: 'direct date equality',
    filter: { timestamp: new Date('2026-01-01T00:00:00.000Z') },
    expected: [1, 2],
  },
  {
    name: 'nested object equality traverses arrays',
    filter: { 'objects.b': { $eq: { c: 5 } } } as PongoFilter<FilterDocument>,
    expected: [1, 2, 3],
  },
  {
    name: 'string ranges exclude numbers',
    filter: { typed: { $gt: '0' } },
    expected: [3, 6],
  },
  {
    name: 'string ranges compare strings byte by byte',
    filter: { tags: { $gte: 'B', $lt: 'b' } },
    expected: [1, 4],
  },
  {
    name: 'element match compares array values like equality',
    filter: { entries: { $elemMatch: { rank: 1 } } },
    expected: [1, 3],
  },
  {
    name: 'element match null equality matches missing fields',
    filter: { entries: { $elemMatch: { rank: null } } },
    expected: [4],
  },
  {
    name: 'deeper missing children do not unwrap a nested array twice',
    filter: { 'traversal.b.c': null } as PongoFilter<FilterDocument>,
    expected: [1, 2, 3, 4, 5],
  },
  {
    name: 'nested null equality excludes scalar and null array parents',
    filter: { 'scalarParents.b': null } as PongoFilter<FilterDocument>,
    expected: [4, 5],
  },
  {
    name: 'nested equality traverses arrays at successive path components',
    filter: { 'groups.entries.rank': 20 } as PongoFilter<FilterDocument>,
    expected: [6],
  },
  {
    name: 'nested null equality traverses arrays at successive path components',
    filter: { 'groups.entries.rank': null } as PongoFilter<FilterDocument>,
    expected: [1, 2, 3, 4, 5],
  },
  {
    name: 'scalar equality does not unwrap nested arrays',
    filter: { nestedArrays: 5 },
    expected: [],
  },
  {
    name: 'scalar membership does not unwrap nested arrays',
    filter: { nestedArrays: { $in: [5] } },
    expected: [],
  },
  {
    name: 'membership alternatives do not unwrap nested arrays',
    filter: { nestedArrays: { $in: [5, 20] } },
    expected: [],
  },
  {
    name: 'scalar ranges do not unwrap nested arrays',
    filter: { nestedArrays: { $gt: 10 } },
    expected: [],
  },
  {
    name: 'nested null equality distinguishes absent children from array traversal',
    filter: { 'traversal.b': null } as PongoFilter<FilterDocument>,
    expected: [2, 3, 4, 5],
  },
  {
    name: 'nested equality traverses one array level',
    filter: { 'traversal.b': 1 } as PongoFilter<FilterDocument>,
    expected: [1],
  },
  {
    name: 'nested null membership distinguishes absent children from array traversal',
    filter: { 'traversal.b': { $in: [null] } } as PongoFilter<FilterDocument>,
    expected: [2, 3, 4, 5],
  },
];

export const filterCases: FilterCase[] = [
  ...traversalFilterCases,
  {
    name: 'negative numeric keys are not negative array positions',
    filter: { 'numericKeys.-1': { $ne: 10 } } as PongoFilter<FilterDocument>,
    expected: [2, 3, 4, 5, 6],
  },
  {
    name: 'large membership traverses negative numeric keys',
    filter: {
      'numericKeys.-1': {
        $in: [10, ...Array.from({ length: 100 }, (_, i) => i + 1000)],
      },
    } as PongoFilter<FilterDocument>,
    expected: [1],
  },
  {
    name: 'all traverses negative numeric keys',
    filter: {
      'numericKeys.-1': { $all: Array.from({ length: 20 }, (_, i) => i) },
    } as PongoFilter<FilterDocument>,
    expected: [1],
  },
  {
    name: 'numeric equality distinguishes arrays from strings and objects',
    filter: { lookalike: 5 },
    expected: [2],
  },
  {
    name: 'numeric exclusion distinguishes arrays from strings and objects',
    filter: { lookalike: { $ne: 5 } },
    expected: [1, 3, 4, 5, 6],
  },
  {
    name: 'numeric membership distinguishes arrays from strings and objects',
    filter: { lookalike: { $in: [5] } },
    expected: [2],
  },
  {
    name: 'string membership keeps strings that look like arrays',
    filter: { lookalike: { $in: ['[5]'] } },
    expected: [1],
  },
  {
    name: 'array equality excludes strings that look like arrays',
    filter: { lookalike: { $eq: [5] } },
    expected: [2],
  },
  {
    name: 'numeric ranges distinguish arrays from strings and objects',
    filter: { lookalike: { $gt: 4 } },
    expected: [2],
  },
  { name: 'null equality', filter: { a: null }, expected: [3, 5] },
  {
    name: 'explicit null equality',
    filter: { a: { $eq: null } },
    expected: [3, 5],
  },
  { name: 'scalar equality on arrays', filter: { a: 5 }, expected: [1, 6] },
  { name: 'not equal', filter: { a: { $ne: 5 } }, expected: [2, 3, 4, 5] },
  {
    name: 'not equal excludes arrays holding the value',
    filter: { tags: { $ne: 'a' } },
    expected: [2, 3, 5, 6],
  },
  {
    name: 'not equal traverses arrays of documents',
    filter: { 'traversal.b': { $ne: 1 } } as PongoFilter<FilterDocument>,
    expected: [2, 3, 4, 5, 6],
  },
  {
    name: 'not equal traverses nested documents and arrays',
    filter: { 'objects.b.c': { $ne: 5 } } as PongoFilter<FilterDocument>,
    expected: [4, 5, 6],
  },
  { name: 'not in', filter: { a: { $nin: [5] } }, expected: [2, 3, 4, 5] },
  { name: 'nor', filter: { $nor: [{ a: 5 }] }, expected: [2, 3, 4, 5] },
  {
    name: 'string membership in arrays',
    filter: { tags: { $in: ['a'] } },
    expected: [1, 4],
  },
  {
    name: 'numeric membership in arrays',
    filter: { a: { $in: [5] } },
    expected: [1, 6],
  },
  {
    name: 'numeric greater than',
    filter: { a: { $gt: 4 } },
    expected: [1, 2, 6],
  },
  {
    name: 'numeric greater than on arrays',
    filter: { arr: { $gt: 10 } },
    expected: [4],
  },
  {
    name: 'numeric greater than or equal',
    filter: { a: { $gte: 10 } },
    expected: [2, 6],
  },
  { name: 'numeric less than', filter: { a: { $lt: 10 } }, expected: [1, 6] },
  {
    name: 'numeric less than or equal',
    filter: { a: { $lte: 5 } },
    expected: [1, 6],
  },
  {
    name: 'string comparison excludes numbers',
    filter: { a: { $gt: 'aaa' } },
    expected: [4],
  },
  {
    name: 'not equal to null',
    filter: { a: { $ne: null } },
    expected: [1, 2, 4, 6],
  },
  { name: 'null membership', filter: { a: { $in: [null] } }, expected: [3, 5] },
  {
    name: 'null exclusion',
    filter: { a: { $nin: [null] } },
    expected: [1, 2, 4, 6],
  },
  { name: 'empty membership', filter: { a: { $in: [] } }, expected: [] },
  {
    name: 'empty exclusion',
    filter: { a: { $nin: [] } },
    expected: [1, 2, 3, 4, 5, 6],
  },
  {
    name: 'large membership list',
    filter: {
      a: { $in: [5, ...Array.from({ length: 1100 }, (_, i) => i + 1000)] },
    },
    expected: [1, 6],
  },
  {
    name: 'large exclusion list',
    filter: {
      a: { $nin: [5, ...Array.from({ length: 1100 }, (_, i) => i + 1000)] },
    },
    expected: [2, 3, 4, 5],
  },
  ...[
    {
      name: 'mixed types',
      path: 'typed',
      values: [true, '1', null],
      expected: [2, 3, 4, 5, 6],
    },
    {
      name: 'literal arrays',
      path: 'nestedArrays',
      values: [[5, 20]],
      expected: [6],
    },
    {
      name: 'nested traversal',
      path: 'traversal.b',
      values: [1],
      expected: [1],
    },
    {
      name: 'nested nulls',
      path: 'traversal.b',
      values: [null],
      expected: [2, 3, 4, 5],
    },
    {
      name: 'dates',
      path: 'timestamp',
      values: [new Date('2026-01-01T00:00:00.000Z')],
      expected: [1, 2],
    },
    {
      name: 'nested arrays stay nested',
      path: 'nestedArrays',
      values: [5],
      expected: [],
    },
  ].flatMap(({ name, path, values, expected }) => [
    {
      name: `large membership preserves ${name}`,
      filter: {
        [path]: {
          $in: [
            ...values,
            ...Array.from({ length: 10_000 }, (_, i) => i + 10_000),
          ],
        },
      },
      expected,
    },
    {
      name: `large exclusion preserves ${name}`,
      filter: {
        [path]: {
          $nin: [
            ...values,
            ...Array.from({ length: 10_000 }, (_, i) => i + 10_000),
          ],
        },
      },
      expected: [1, 2, 3, 4, 5, 6].filter((id) => !expected.includes(id)),
    },
  ]),
  {
    name: 'date equality',
    filter: { timestamp: { $eq: new Date('2026-01-01T00:00:00.000Z') } },
    expected: [1, 2],
  },
  {
    name: 'date membership',
    filter: { timestamp: { $in: [new Date('2026-01-01T00:00:00.000Z')] } },
    expected: [1, 2],
  },
  {
    name: 'date ranges include matching array elements',
    filter: { timestamp: { $gte: new Date('2026-01-01T00:00:00.000Z') } },
    expected: [1, 2],
  },
  {
    name: 'nor with multiple fields',
    filter: { $nor: [{ a: 5 }, { tags: 'c' }] },
    expected: [3, 4, 5],
  },
  {
    name: 'numeric equality excludes booleans',
    filter: { typed: 1 },
    expected: [1, 4],
  },
  {
    name: 'boolean equality excludes numbers',
    filter: { typed: true },
    expected: [2, 4],
  },
  {
    name: 'string equality excludes numbers',
    filter: { typed: '1' },
    expected: [3, 6],
  },
  {
    name: 'null equality on array elements',
    filter: { typed: null },
    expected: [5, 6],
  },
  {
    name: 'numeric range excludes booleans',
    filter: { typed: { $gt: 0 } },
    expected: [1, 4],
  },
  { name: 'literal array equality', filter: { a: [5, 20] }, expected: [6] },
  { name: 'literal array inequality', filter: { a: [20, 5] }, expected: [] },
  {
    name: 'array value membership',
    filter: { a: { $in: [[5, 20]] } },
    expected: [6],
  },
  {
    name: 'element match with strings',
    filter: { entries: { $elemMatch: { name: 'target' } } },
    expected: [1, 2],
  },
  {
    name: 'element match requires the same element',
    filter: { entries: { $elemMatch: { name: 'target', rank: 2 } } },
    expected: [2],
  },
  {
    name: 'all requires every array value',
    filter: { tags: { $all: ['a', 'b'] } },
    expected: [1],
  },
  {
    name: 'all accepts a large set of required values',
    filter: { a: { $all: Array.from({ length: 10_000 }, (_, i) => i) } },
    expected: [],
  },
  {
    name: 'all matches every value from a large required set',
    filter: { allValues: { $all: Array.from({ length: 20 }, (_, i) => i) } },
    expected: [1],
  },
  {
    name: 'all combines values across nested array parents',
    filter: {
      'allTraversal.a': { $all: Array.from({ length: 20 }, (_, i) => i) },
    } as PongoFilter<FilterDocument>,
    expected: [1],
  },
  {
    name: 'all preserves types in a large mixed required set',
    filter: {
      allValues: {
        $all: [
          ...Array.from({ length: 20 }, (_, i) => i),
          null,
          'x',
          true,
          [1, 2],
          { v: 1 },
          new Date('2026-01-01T00:00:00.000Z'),
        ],
      },
    },
    expected: [1],
  },
  {
    name: 'all ignores duplicate required values in a large list',
    filter: { a: { $all: [20, ...Array.from({ length: 10_000 }, () => 5)] } },
    expected: [6],
  },
  {
    name: 'all with no values matches no documents',
    filter: { tags: { $all: [] } },
    expected: [],
  },
  {
    name: 'all distinguishes numbers and booleans',
    filter: { typed: { $all: [1, true] } },
    expected: [4],
  },
  {
    name: 'all matches a scalar or an array element',
    filter: { a: { $all: [5] } },
    expected: [1, 6],
  },
  {
    name: 'size matches only arrays',
    filter: { a: { $size: 0 } },
    expected: [],
  },
  {
    name: 'size matches empty arrays and excludes missing fields',
    filter: { tags: { $size: 0 } },
    expected: [3],
  },
];

export const positionalFilterCases: {
  filter: PongoFilter<FilterDocument>;
  expected: number[];
}[] = [
  { filter: { 'arr.0': 1 } as PongoFilter<FilterDocument>, expected: [4] },
  {
    filter: { 'arr.0': { $gt: 2 } } as PongoFilter<FilterDocument>,
    expected: [5],
  },
  {
    filter: { 'arr.0': { $in: [1] } } as PongoFilter<FilterDocument>,
    expected: [4],
  },
  {
    filter: {
      'nestedArrays.0': { $eq: [5, 20] },
    } as PongoFilter<FilterDocument>,
    expected: [6],
  },
  {
    filter: {
      'groups.0.entries': { $elemMatch: { rank: 20 } },
    } as PongoFilter<FilterDocument>,
    expected: [6],
  },
];

export const knownDifferenceCases: (FilterCase & { mongoDB: number[] })[] = [
  {
    name: 'embedded document equality matches documents containing the fields',
    filter: { entries: { name: 'target' } },
    expected: [1, 2],
    mongoDB: [],
  },
];
