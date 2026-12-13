import type { PongoFilter } from '../core';

export type FilterDocument = {
  _id: string;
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
  updated?: boolean;
};

export type FilterCase = {
  name: string;
  filter: PongoFilter<FilterDocument>;
  documents: FilterDocument[];
  matches: string[];
};

type MembershipPreservation = {
  name: string;
  path: string;
  values: unknown[];
  documents: FilterDocument[];
  matches: string[];
};

const membershipPreservations: MembershipPreservation[] = [
  {
    name: 'mixed types',
    path: 'typed',
    values: [true, '1', null],
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['2', '3', '4', '5', '6'],
  },
  {
    name: 'literal arrays',
    path: 'nestedArrays',
    values: [[5, 20]],
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: ['6'],
  },
  {
    name: 'nested traversal',
    path: 'traversal.b',
    values: [1],
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['1'],
  },
  {
    name: 'nested nulls',
    path: 'traversal.b',
    values: [null],
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['2', '3', '4', '5'],
  },
  {
    name: 'dates',
    path: 'timestamp',
    values: [new Date('2026-01-01T00:00:00.000Z')],
    documents: [
      { _id: '1', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      { _id: '2', timestamp: [new Date('2026-01-01T00:00:00.000Z')] },
      { _id: '3' },
    ],
    matches: ['1', '2'],
  },
  {
    name: 'nested arrays stay nested',
    path: 'nestedArrays',
    values: [5],
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: [],
  },
];

const lookalikeScalars = (): FilterDocument[] => [
  { _id: '1', typed: 1 },
  { _id: '2', typed: true },
  { _id: '3', typed: '1' },
  { _id: '4', typed: [true, 1] },
  { _id: '5', typed: null },
  { _id: '6', typed: [null, '1'] },
  { _id: '7', typed: 'true' },
  { _id: '8' },
];

export const traversalFilterCases: FilterCase[] = [
  {
    name: 'direct date equality',
    filter: { timestamp: new Date('2026-01-01T00:00:00.000Z') },
    documents: [
      { _id: '1', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      { _id: '2', timestamp: [new Date('2026-01-01T00:00:00.000Z')] },
      { _id: '3' },
    ],
    matches: ['1', '2'],
  },
  {
    name: 'nested object equality traverses arrays',
    filter: { 'objects.b': { $eq: { c: 5 } } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', objects: [{ b: { c: 5 } }] },
      { _id: '2', objects: { b: { c: 5 } } },
      { _id: '3', objects: [{ b: [{ c: 5 }] }] },
      { _id: '4', objects: { b: { c: 6 } } },
      { _id: '5' },
    ],
    matches: ['1', '2', '3'],
  },
  {
    name: 'embedded document equality matches whole array elements',
    filter: {
      entries: { $eq: { name: 'target', rank: 1 } },
    },
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'other', rank: 2 },
          { name: 'target', rank: 1 },
        ],
      },
      { _id: '2', entries: { name: 'target', rank: 1 } },
      { _id: '3', entries: [{ name: 'target', rank: 1, extra: true }] },
      { _id: '4', entries: [[{ name: 'target', rank: 1 }]] },
      { _id: '5', entries: [{ name: 'target' }] },
      { _id: '6' },
    ] as FilterDocument[],
    matches: ['1', '2'],
  },
  {
    name: 'string ranges exclude numbers',
    filter: { typed: { $gt: '0' } },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['3', '6'],
  },
  {
    name: 'string ranges compare strings byte by byte',
    filter: { tags: { $gte: 'B', $lt: 'b' } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: ['1', '4'],
  },
  {
    name: 'element match compares array values like equality',
    filter: { entries: { $elemMatch: { rank: 1 } } },
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'target', rank: 1 },
          { name: 'other', rank: 2 },
        ],
      },
      { _id: '2', entries: [{ name: 'target', rank: 2 }] },
      { _id: '3', entries: [{ name: 'multi', rank: [1, 2] }] },
      { _id: '4', entries: [{}] },
      { _id: '5' },
    ],
    matches: ['1', '3'],
  },
  {
    name: 'element match null equality matches missing fields',
    filter: { entries: { $elemMatch: { rank: null } } },
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'target', rank: 1 },
          { name: 'other', rank: 2 },
        ],
      },
      { _id: '2', entries: [{ name: 'target', rank: 2 }] },
      { _id: '3', entries: [{ name: 'multi', rank: [1, 2] }] },
      { _id: '4', entries: [{}] },
      { _id: '5' },
    ],
    matches: ['4'],
  },
  {
    name: 'deeper missing children do not unwrap a nested array twice',
    filter: { 'traversal.b.c': null } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['1', '2', '3', '4', '5'],
  },
  {
    name: 'nested null equality excludes scalar and null array parents',
    filter: { 'scalarParents.b': null } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', scalarParents: [1] },
      { _id: '2', scalarParents: [null] },
      { _id: '3', scalarParents: [] },
      { _id: '4', scalarParents: [{ b: null }] },
      { _id: '5', scalarParents: 5 },
      { _id: '6', scalarParents: [{ b: 1 }] },
    ],
    matches: ['4', '5'],
  },
  {
    name: 'nested equality traverses arrays at successive path components',
    filter: { 'groups.entries.rank': 20 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1' },
      { _id: '6', groups: [{ entries: [{ rank: 20 }] }] },
    ],
    matches: ['6'],
  },
  {
    name: 'nested null equality traverses arrays at successive path components',
    filter: { 'groups.entries.rank': null } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1' },
      { _id: '6', groups: [{ entries: [{ rank: 20 }] }] },
    ],
    matches: ['1'],
  },
  {
    name: 'scalar equality does not unwrap nested arrays',
    filter: { nestedArrays: 5 },
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: [],
  },
  {
    name: 'scalar membership does not unwrap nested arrays',
    filter: { nestedArrays: { $in: [5] } },
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: [],
  },
  {
    name: 'membership alternatives do not unwrap nested arrays',
    filter: { nestedArrays: { $in: [5, 20] } },
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: [],
  },
  {
    name: 'scalar ranges do not unwrap nested arrays',
    filter: { nestedArrays: { $gt: 10 } },
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: [],
  },
  {
    name: 'nested null equality distinguishes absent children from array traversal',
    filter: { 'traversal.b': null } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['2', '3', '4', '5'],
  },
  {
    name: 'nested equality traverses one array level',
    filter: { 'traversal.b': 1 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['1'],
  },
  {
    name: 'nested null membership distinguishes absent children from array traversal',
    filter: { 'traversal.b': { $in: [null] } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['2', '3', '4', '5'],
  },
];

export const filterCases: FilterCase[] = [
  ...traversalFilterCases,
  {
    name: 'negative numeric keys are not negative array positions',
    filter: { 'numericKeys.-1': { $ne: 10 } } as PongoFilter<FilterDocument>,
    documents: [
      {
        _id: '1',
        numericKeys: [
          {
            '-1': [
              0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
              19,
            ],
          },
          10,
        ],
      },
      { _id: '2', numericKeys: [5, 10] },
      { _id: '3' },
    ],
    matches: ['2', '3'],
  },
  {
    name: 'large membership traverses negative numeric keys',
    filter: {
      'numericKeys.-1': {
        $in: [10, ...Array.from({ length: 100 }, (_, i) => i + 1000)],
      },
    } as PongoFilter<FilterDocument>,
    documents: [
      {
        _id: '1',
        numericKeys: [
          {
            '-1': [
              0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
              19,
            ],
          },
          10,
        ],
      },
      { _id: '2', numericKeys: [5, 10] },
      { _id: '3' },
    ],
    matches: ['1'],
  },
  {
    name: 'all traverses negative numeric keys',
    filter: {
      'numericKeys.-1': { $all: Array.from({ length: 20 }, (_, i) => i) },
    } as PongoFilter<FilterDocument>,
    documents: [
      {
        _id: '1',
        numericKeys: [
          {
            '-1': [
              0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
              19,
            ],
          },
          10,
        ],
      },
      { _id: '2', numericKeys: [5, 10] },
      { _id: '3' },
    ],
    matches: ['1'],
  },
  {
    name: 'numeric equality distinguishes arrays from strings and objects',
    filter: { lookalike: 5 },
    documents: [
      { _id: '1', lookalike: '[5]' },
      { _id: '2', lookalike: [5] },
      { _id: '3', lookalike: { v: 5 } },
      { _id: '4', lookalike: '[malformed' },
      { _id: '5', lookalike: null },
      { _id: '6', lookalike: '{"v":5}' },
    ],
    matches: ['2'],
  },
  {
    name: 'numeric exclusion distinguishes arrays from strings and objects',
    filter: { lookalike: { $ne: 5 } },
    documents: [
      { _id: '1', lookalike: '[5]' },
      { _id: '2', lookalike: [5] },
      { _id: '3', lookalike: { v: 5 } },
      { _id: '4', lookalike: '[malformed' },
      { _id: '5', lookalike: null },
      { _id: '6', lookalike: '{"v":5}' },
    ],
    matches: ['1', '3', '4', '5', '6'],
  },
  {
    name: 'numeric membership distinguishes arrays from strings and objects',
    filter: { lookalike: { $in: [5] } },
    documents: [
      { _id: '1', lookalike: '[5]' },
      { _id: '2', lookalike: [5] },
      { _id: '3', lookalike: { v: 5 } },
      { _id: '4', lookalike: '[malformed' },
      { _id: '5', lookalike: null },
      { _id: '6', lookalike: '{"v":5}' },
    ],
    matches: ['2'],
  },
  {
    name: 'string membership keeps strings that look like arrays',
    filter: { lookalike: { $in: ['[5]'] } },
    documents: [
      { _id: '1', lookalike: '[5]' },
      { _id: '2', lookalike: [5] },
      { _id: '3', lookalike: { v: 5 } },
      { _id: '4', lookalike: '[malformed' },
      { _id: '5', lookalike: null },
      { _id: '6', lookalike: '{"v":5}' },
    ],
    matches: ['1'],
  },
  {
    name: 'array equality excludes strings that look like arrays',
    filter: { lookalike: { $eq: [5] } },
    documents: [
      { _id: '1', lookalike: '[5]' },
      { _id: '2', lookalike: [5] },
      { _id: '3', lookalike: { v: 5 } },
      { _id: '4', lookalike: '[malformed' },
      { _id: '5', lookalike: null },
      { _id: '6', lookalike: '{"v":5}' },
    ],
    matches: ['2'],
  },
  {
    name: 'numeric ranges distinguish arrays from strings and objects',
    filter: { lookalike: { $gt: 4 } },
    documents: [
      { _id: '1', lookalike: '[5]' },
      { _id: '2', lookalike: [5] },
      { _id: '3', lookalike: { v: 5 } },
      { _id: '4', lookalike: '[malformed' },
      { _id: '5', lookalike: null },
      { _id: '6', lookalike: '{"v":5}' },
    ],
    matches: ['2'],
  },
  {
    name: 'null equality',
    filter: { a: null },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['3', '5'],
  },
  {
    name: 'explicit null equality',
    filter: { a: { $eq: null } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['3', '5'],
  },
  {
    name: 'scalar equality on arrays',
    filter: { a: 5 },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '6'],
  },
  {
    name: 'not equal',
    filter: { a: { $ne: 5 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['2', '3', '4', '5'],
  },
  {
    name: 'not equal excludes arrays holding the value',
    filter: { tags: { $ne: 'a' } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: ['2', '3', '5'],
  },
  {
    name: 'not equal traverses arrays of documents',
    filter: { 'traversal.b': { $ne: 1 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', traversal: [{ b: 1 }] },
      { _id: '2', traversal: [{ b: null }] },
      { _id: '3' },
      { _id: '4', traversal: [{}] },
      { _id: '5', traversal: 5 },
      { _id: '6', traversal: [[{ b: 1 }]] },
    ],
    matches: ['2', '3', '4', '5', '6'],
  },
  {
    name: 'not equal traverses nested documents and arrays',
    filter: { 'objects.b.c': { $ne: 5 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', objects: [{ b: { c: 5 } }] },
      { _id: '2', objects: { b: { c: 5 } } },
      { _id: '3', objects: [{ b: [{ c: 5 }] }] },
      { _id: '4', objects: { b: { c: 6 } } },
      { _id: '5' },
    ],
    matches: ['4', '5'],
  },
  {
    name: 'not in',
    filter: { a: { $nin: [5] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['2', '3', '4', '5'],
  },
  {
    name: 'nor',
    filter: { $nor: [{ a: 5 }] },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['2', '3', '4', '5'],
  },
  {
    name: 'string membership in arrays',
    filter: { tags: { $in: ['a'] } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: ['1', '4'],
  },
  {
    name: 'string membership with several values in arrays',
    filter: { tags: { $in: ['a', 'c'] } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: ['1', '2', '4'],
  },
  {
    name: 'numeric membership in arrays',
    filter: { a: { $in: [5] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '6'],
  },
  {
    name: 'numeric greater than',
    filter: { a: { $gt: 4 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '2', '6'],
  },
  {
    name: 'numeric greater than on arrays',
    filter: { arr: { $gt: 10 } },
    documents: [
      { _id: '1' },
      { _id: '4', arr: [1, 7, 12] },
      { _id: '5', arr: [3] },
    ],
    matches: ['4'],
  },
  {
    name: 'numeric greater than or equal',
    filter: { a: { $gte: 10 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['2', '6'],
  },
  {
    name: 'numeric less than',
    filter: { a: { $lt: 10 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '6'],
  },
  {
    name: 'numeric less than or equal',
    filter: { a: { $lte: 5 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '6'],
  },
  {
    name: 'two-sided numeric range excludes strings',
    filter: { a: { $gte: 5, $lte: 10 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '2', '6'],
  },
  {
    name: 'two-sided numeric range lets each bound match a different element',
    filter: { arr: { $gt: 10, $lt: 5 } },
    documents: [
      { _id: '1' },
      { _id: '4', arr: [1, 7, 12] },
      { _id: '5', arr: [3] },
    ],
    matches: ['4'],
  },
  {
    name: 'two-sided numeric range through arrays of documents',
    filter: {
      'entries.rank': { $gt: 1, $lt: 2 },
    } as PongoFilter<FilterDocument>,
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'target', rank: 1 },
          { name: 'other', rank: 2 },
        ],
      },
      { _id: '2', entries: [{ name: 'target', rank: 2 }] },
      { _id: '3', entries: [{ name: 'multi', rank: [1, 2] }] },
      { _id: '4', entries: [{}] },
      { _id: '5' },
    ],
    matches: ['1', '3'],
  },
  {
    name: 'numeric membership excludes strings and booleans',
    filter: { typed: { $in: [1, 2] } },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['1', '4'],
  },
  {
    name: 'membership with mixed value types',
    filter: { typed: { $in: [1, '1'] } },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['1', '3', '4', '6'],
  },
  {
    name: 'exclusion keeps strings that look like numbers and booleans apart from them',
    filter: { typed: { $nin: ['1', 'true'] } },
    documents: lookalikeScalars(),
    matches: ['1', '2', '4', '5', '8'],
  },
  {
    name: 'numeric exclusion keeps strings and booleans',
    filter: { typed: { $nin: [1, 2] } },
    documents: lookalikeScalars(),
    matches: ['2', '3', '5', '6', '7', '8'],
  },
  {
    name: 'not equal to a string that looks like a boolean keeps the boolean',
    filter: { typed: { $ne: 'true' } },
    documents: lookalikeScalars(),
    matches: ['1', '2', '3', '4', '5', '6', '8'],
  },
  {
    name: 'boolean membership excludes strings that look like booleans',
    filter: { typed: { $in: [true, false] } },
    documents: lookalikeScalars(),
    matches: ['2', '4'],
  },
  {
    name: 'membership with numbers and strings matches each type',
    filter: { a: { $in: [5, 'abc'] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '4', '6'],
  },
  {
    name: 'string comparison excludes numbers',
    filter: { a: { $gt: 'aaa' } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['4'],
  },
  {
    name: 'not equal to null',
    filter: { a: { $ne: null } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '2', '4', '6'],
  },
  {
    name: 'null membership',
    filter: { a: { $in: [null] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['3', '5'],
  },
  {
    name: 'null exclusion',
    filter: { a: { $nin: [null] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '2', '4', '6'],
  },
  {
    name: 'empty membership',
    filter: { a: { $in: [] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: [],
  },
  {
    name: 'empty exclusion',
    filter: { a: { $nin: [] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '2', '3', '4', '5', '6'],
  },
  {
    name: 'large membership list',
    filter: {
      a: { $in: [5, ...Array.from({ length: 1100 }, (_, i) => i + 1000)] },
    },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '6'],
  },
  {
    name: 'large exclusion list',
    filter: {
      a: { $nin: [5, ...Array.from({ length: 1100 }, (_, i) => i + 1000)] },
    },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['2', '3', '4', '5'],
  },
  ...membershipPreservations.flatMap(
    ({ name, path, values, documents, matches }): FilterCase[] => [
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
        documents,
        matches,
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
        documents,
        matches: documents
          .map(({ _id }) => _id)
          .filter((id) => !matches.includes(id)),
      },
    ],
  ),
  {
    name: 'date equality',
    filter: { timestamp: { $eq: new Date('2026-01-01T00:00:00.000Z') } },
    documents: [
      { _id: '1', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      { _id: '2', timestamp: [new Date('2026-01-01T00:00:00.000Z')] },
      { _id: '3' },
    ],
    matches: ['1', '2'],
  },
  {
    name: 'date membership',
    filter: { timestamp: { $in: [new Date('2026-01-01T00:00:00.000Z')] } },
    documents: [
      { _id: '1', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      { _id: '2', timestamp: [new Date('2026-01-01T00:00:00.000Z')] },
      { _id: '3' },
    ],
    matches: ['1', '2'],
  },
  {
    name: 'date ranges include matching array elements',
    filter: { timestamp: { $gte: new Date('2026-01-01T00:00:00.000Z') } },
    documents: [
      { _id: '1', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      { _id: '2', timestamp: [new Date('2026-01-01T00:00:00.000Z')] },
      { _id: '3' },
    ],
    matches: ['1', '2'],
  },
  {
    name: 'nor with multiple fields',
    filter: { $nor: [{ a: 5 }, { tags: 'c' }] },
    documents: [
      { _id: '1', a: 5, tags: ['a', 'b'] },
      { _id: '2', a: 10, tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', a: 'abc', tags: ['a'] },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['3', '4', '5'],
  },
  {
    name: 'numeric equality excludes booleans',
    filter: { typed: 1 },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['1', '4'],
  },
  {
    name: 'boolean equality excludes numbers',
    filter: { typed: true },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['2', '4'],
  },
  {
    name: 'string equality excludes numbers',
    filter: { typed: '1' },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['3', '6'],
  },
  {
    name: 'null equality on array elements',
    filter: { typed: null },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['5', '6'],
  },
  {
    name: 'numeric range excludes booleans',
    filter: { typed: { $gt: 0 } },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['1', '4'],
  },
  {
    name: 'literal array equality',
    filter: { a: [5, 20] },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['6'],
  },
  {
    name: 'literal array inequality',
    filter: { a: [20, 5] },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: [],
  },
  {
    name: 'array value membership',
    filter: { a: { $in: [[5, 20]] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['6'],
  },
  {
    name: 'element match with strings',
    filter: { entries: { $elemMatch: { name: 'target' } } },
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'target', rank: 1 },
          { name: 'other', rank: 2 },
        ],
      },
      { _id: '2', entries: [{ name: 'target', rank: 2 }] },
      { _id: '3', entries: [{ name: 'multi', rank: [1, 2] }] },
      { _id: '4', entries: [{}] },
      { _id: '5' },
    ],
    matches: ['1', '2'],
  },
  {
    name: 'element match requires the same element',
    filter: { entries: { $elemMatch: { name: 'target', rank: 2 } } },
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'target', rank: 1 },
          { name: 'other', rank: 2 },
        ],
      },
      { _id: '2', entries: [{ name: 'target', rank: 2 }] },
      { _id: '3', entries: [{ name: 'multi', rank: [1, 2] }] },
      { _id: '4', entries: [{}] },
      { _id: '5' },
    ],
    matches: ['2'],
  },
  {
    name: 'all requires every array value',
    filter: { tags: { $all: ['a', 'b'] } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: ['1'],
  },
  {
    name: 'all accepts a large set of required values',
    filter: { a: { $all: Array.from({ length: 10_000 }, (_, i) => i) } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: [],
  },
  {
    name: 'all matches every value from a large required set',
    filter: { allValues: { $all: Array.from({ length: 20 }, (_, i) => i) } },
    documents: [
      {
        _id: '1',
        allValues: [
          0,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          9,
          10,
          11,
          12,
          13,
          14,
          15,
          16,
          17,
          18,
          19,
          null,
          'x',
          true,
          [1, 2],
          { v: 1 },
          new Date('2026-01-01T00:00:00.000Z'),
        ],
      },
      { _id: '2' },
    ],
    matches: ['1'],
  },
  {
    name: 'all combines values across nested array parents',
    filter: {
      'allTraversal.a': { $all: Array.from({ length: 20 }, (_, i) => i) },
    } as PongoFilter<FilterDocument>,
    documents: [
      {
        _id: '1',
        allTraversal: [
          { a: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
          { a: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19] },
        ],
      },
      { _id: '2' },
    ],
    matches: ['1'],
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
    documents: [
      {
        _id: '1',
        allValues: [
          0,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          9,
          10,
          11,
          12,
          13,
          14,
          15,
          16,
          17,
          18,
          19,
          null,
          'x',
          true,
          [1, 2],
          { v: 1 },
          new Date('2026-01-01T00:00:00.000Z'),
        ],
      },
      { _id: '2' },
    ],
    matches: ['1'],
  },
  {
    name: 'all ignores duplicate required values in a large list',
    filter: { a: { $all: [20, ...Array.from({ length: 10_000 }, () => 5)] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['6'],
  },
  {
    name: 'all with no values matches no documents',
    filter: { tags: { $all: [] } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: [],
  },
  {
    name: 'all distinguishes numbers and booleans',
    filter: { typed: { $all: [1, true] } },
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: true },
      { _id: '3', typed: '1' },
      { _id: '4', typed: [true, 1] },
      { _id: '5', typed: null },
      { _id: '6', typed: [null, '1'] },
    ],
    matches: ['4'],
  },
  {
    name: 'all matches a scalar or an array element',
    filter: { a: { $all: [5] } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: ['1', '6'],
  },
  {
    name: 'size matches only arrays',
    filter: { a: { $size: 0 } },
    documents: [
      { _id: '1', a: 5 },
      { _id: '2', a: 10 },
      { _id: '3' },
      { _id: '4', a: 'abc' },
      { _id: '5', a: null },
      { _id: '6', a: [5, 20] },
    ],
    matches: [],
  },
  {
    name: 'size matches empty arrays and excludes missing fields',
    filter: { tags: { $size: 0 } },
    documents: [
      { _id: '1', tags: ['a', 'b'] },
      { _id: '2', tags: ['c'] },
      { _id: '3', tags: [] },
      { _id: '4', tags: ['a'] },
      { _id: '5' },
    ],
    matches: ['3'],
  },
];

export const positionalFilterCases: Omit<FilterCase, 'name'>[] = [
  {
    filter: { 'typed.0': 1 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [1, 2] },
      { _id: '2', typed: [[1]] },
      { _id: '3', typed: [{ '0': 1 }] },
      { _id: '4', typed: { '0': [1] } },
      { _id: '5', typed: [[1, 2], [3]] },
    ],
    matches: ['1', '3', '4'],
  },
  {
    filter: { 'typed.0': { $gt: 1 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [2] },
      { _id: '2', typed: [[2]] },
      { _id: '3', typed: [{ '0': 2 }] },
      { _id: '4', typed: { '0': [2] } },
      { _id: '5', typed: [1, { '0': 5 }] },
      { _id: '6', typed: 3 },
      { _id: '7', typed: { '0': 2 } },
    ],
    matches: ['1', '3', '4', '5', '7'],
  },
  {
    filter: { 'typed.0': { $in: [1, 'a'] } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: ['a'] },
      { _id: '2', typed: [[1]] },
      { _id: '3', typed: [{ '0': 'a' }] },
      { _id: '4', typed: { '0': [1] } },
      { _id: '5', typed: [2, { '0': 1 }] },
      { _id: '6', typed: 1 },
    ],
    matches: ['1', '3', '4', '5'],
  },
  {
    filter: { 'typed.0': { $nin: ['a', 1] } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: 1 },
      { _id: '2', typed: 'a' },
      { _id: '3', typed: [1] },
      { _id: '4', typed: { '0': 'a' } },
    ],
    matches: ['1', '2'],
  },
  {
    filter: { 'typed.0': { $ne: 1 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [1] },
      { _id: '2', typed: [[1]] },
      { _id: '3', typed: [{ '0': 1 }] },
      { _id: '4', typed: [2, { '0': 1 }] },
      { _id: '5', typed: {} },
      { _id: '6' },
    ],
    matches: ['2', '5', '6'],
  },
  {
    filter: { 'typed.0': { $nin: [1, 2] } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [1] },
      { _id: '2', typed: [[2]] },
      { _id: '3', typed: [{ '0': 2 }] },
      { _id: '4', typed: [3, { '0': 1 }] },
      { _id: '5', typed: [3] },
    ],
    matches: ['2', '5'],
  },
  {
    filter: { 'typed.0': [1] } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [[1]] },
      { _id: '2', typed: [[[1]]] },
      { _id: '3', typed: [{ '0': [1] }] },
      { _id: '4', typed: { '0': [[1]] } },
      { _id: '5', typed: [1] },
    ],
    matches: ['1', '3', '4'],
  },
  {
    filter: { 'typed.0': null } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [] },
      { _id: '2', typed: [null] },
      { _id: '3', typed: [[null]] },
      { _id: '4', typed: { '0': null } },
      { _id: '5', typed: {} },
      { _id: '6' },
      { _id: '7', typed: [1] },
      { _id: '8', typed: [{ a: 1 }] },
      { _id: '9', typed: 5 },
      { _id: '10', typed: [1, { a: 1 }] },
    ],
    matches: ['10', '2', '4', '5', '6', '8', '9'],
  },
  {
    filter: { 'typed.0.rank': null } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [5] },
      { _id: '2', typed: [[5]] },
      { _id: '3', typed: [[{}]] },
      { _id: '4', typed: [{}] },
      { _id: '5', typed: [[]] },
      { _id: '6', typed: { '0': 5 } },
      { _id: '7', typed: [{ rank: 1 }] },
      { _id: '8', typed: [[{ rank: 1 }]] },
    ],
    matches: ['3', '4', '6', '7'],
  },
  {
    filter: { 'typed.0': { $size: 2 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [[1, 2]] },
      { _id: '2', typed: [[1], [1, 2]] },
      { _id: '3', typed: [{ '0': [1, 2] }] },
      { _id: '4', typed: { '0': [1, 2] } },
      { _id: '5', typed: [1, 2] },
    ],
    matches: ['1', '3', '4'],
  },
  {
    filter: { 'typed.0': { $size: 1 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [[1]] },
      { _id: '2', typed: [1] },
      { _id: '3', typed: [{ '0': [1] }] },
      { _id: '4', typed: [{ '0': 5 }] },
      { _id: '5', typed: { '0': 'x' } },
      { _id: '6', typed: { '0': { a: 1 } } },
    ],
    matches: ['1', '3'],
  },
  {
    filter: { 'typed.0': { $all: [1, 2] } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [[1, 2]] },
      { _id: '2', typed: [{ '0': [2, 1] }] },
      { _id: '3', typed: { '0': [1, 2, 3] } },
      { _id: '4', typed: [1, 2] },
    ],
    matches: ['2', '3'],
  },
  {
    filter: {
      'typed.0': { $elemMatch: { x: 1 } },
    } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [[{ x: 1 }]] },
      { _id: '2', typed: [{ '0': [{ x: 1 }] }] },
      { _id: '3', typed: [{ x: 1 }] },
      { _id: '4', typed: { '0': [{ x: 1 }] } },
    ],
    matches: ['1', '2', '4'],
  },
  {
    filter: { 'typed.0.rank': 1 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [{ rank: 1 }] },
      { _id: '2', typed: [{ rank: [1] }] },
      { _id: '3', typed: [[{ rank: 1 }]] },
      { _id: '4', typed: { '0': { rank: 1 } } },
      { _id: '5', typed: [{ '0': { rank: 1 } }] },
      { _id: '6', typed: [{ rank: 2 }, { rank: 1 }] },
      { _id: '7', typed: [{ '0': [{ rank: 1 }] }] },
    ],
    matches: ['1', '2', '3', '4', '5', '7'],
  },
  {
    filter: { 'typed.items.0': 1 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [{ items: [2] }, { items: [1] }] },
      { _id: '2', typed: [{ items: [[1]] }] },
      { _id: '3', typed: { items: [1] } },
      { _id: '4', typed: [[{ items: [1] }]] },
    ],
    matches: ['1', '3'],
  },
  {
    filter: { 'typed.0.0': 1 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1', typed: [[1]] },
      { _id: '2', typed: [[[1]]] },
      { _id: '3', typed: [[{ '0': 1 }]] },
      { _id: '4', typed: [{ '0': [1] }] },
      { _id: '5', typed: [1] },
    ],
    matches: ['1', '3', '4'],
  },
  {
    filter: { 'arr.0': 1 } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1' },
      { _id: '4', arr: [1, 7, 12] },
      { _id: '5', arr: [3] },
    ],
    matches: ['4'],
  },
  {
    filter: { 'arr.0': { $gt: 2 } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1' },
      { _id: '4', arr: [1, 7, 12] },
      { _id: '5', arr: [3] },
    ],
    matches: ['5'],
  },
  {
    filter: { 'arr.0': { $in: [1] } } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1' },
      { _id: '4', arr: [1, 7, 12] },
      { _id: '5', arr: [3] },
    ],
    matches: ['4'],
  },
  {
    filter: {
      'nestedArrays.0': { $eq: [5, 20] },
    } as PongoFilter<FilterDocument>,
    documents: [{ _id: '1' }, { _id: '6', nestedArrays: [[5, 20]] }],
    matches: ['6'],
  },
  {
    filter: {
      'groups.0.entries': { $elemMatch: { rank: 20 } },
    } as PongoFilter<FilterDocument>,
    documents: [
      { _id: '1' },
      { _id: '6', groups: [{ entries: [{ rank: 20 }] }] },
    ],
    matches: ['6'],
  },
];

export type FilterDatabase = 'PostgreSQL' | 'SQLite';

export const knownDifferenceCases: (FilterCase & {
  mongoDB: string[];
  database?: FilterDatabase;
})[] = [
  {
    name: 'embedded document equality ignores field order on PostgreSQL',
    filter: { objects: { $eq: { a: 1, b: 2 } } },
    documents: [
      { _id: '1', objects: { a: 1, b: 2 } },
      { _id: '2', objects: { b: 2, a: 1 } },
      { _id: '3', objects: [{ b: 2, a: 1 }] },
      { _id: '4', objects: [{ a: 1, b: 2 }] },
    ],
    matches: ['1', '2', '3', '4'],
    mongoDB: ['1', '4'],
    database: 'PostgreSQL',
  },
  {
    name: 'embedded document equality matches documents containing the fields',
    filter: { entries: { name: 'target' } },
    documents: [
      {
        _id: '1',
        entries: [
          { name: 'target', rank: 1 },
          { name: 'other', rank: 2 },
        ],
      },
      { _id: '2', entries: [{ name: 'target', rank: 2 }] },
      { _id: '3', entries: [{ name: 'multi', rank: [1, 2] }] },
      { _id: '4', entries: [{}] },
      { _id: '5' },
    ],
    matches: ['1', '2'],
    mongoDB: [],
  },
];
