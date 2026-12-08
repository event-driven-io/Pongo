import type { SQL } from '@event-driven-io/dumbo';
import type {
  PongoCollection,
  PongoCollectionSQLBuilder,
  PongoFilter,
} from '../core';

export type FilterIndexDocument = {
  _id: string;
  k: number;
  a?: number | string | null | number[];
  tags?: string[];
  nested?: { a: number | number[] };
  entries?: { name: string; rank: number }[];
  label?: { text: string | string[] };
  title?: string;
  nestedArrays?: number[][];
  groups?: { entries: { rank: number }[] }[];
};

export type FilterIndexCase = {
  name: string;
  filter: PongoFilter<FilterIndexDocument>;
  index: string | null;
  ids?: string[];
};

export const filteredOperations = [
  'find',
  'findOne',
  'countDocuments',
  'updateOne',
  'replaceOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
] as const;

export const filterIndexingQuery = (
  builder: PongoCollectionSQLBuilder,
  operation: (typeof filteredOperations)[number],
  filter: PongoFilter<FilterIndexDocument>,
): SQL => {
  switch (operation) {
    case 'updateOne':
    case 'updateMany':
      return builder[operation](filter, { $set: { k: 42 } });
    case 'replaceOne':
      return builder.replaceOne(filter, { k: 42 });
    default:
      return builder[operation](filter);
  }
};

export const seedFilterIndexingCollection = async (
  collection: PongoCollection<FilterIndexDocument>,
) => {
  for (let batch = 0; batch < 10; batch++) {
    await collection.insertMany(
      Array.from({ length: 500 }, (_, i) => {
        const k = batch * 500 + i;
        return {
          _id: String(k),
          k,
          a: k,
          nested: { a: k },
          tags: [`tag-${k}`],
          entries: [{ name: `entry-${k}`, rank: k }],
          label: { text: `value-${String(k).padStart(4, '0')}` },
          title: `value-${String(k).padStart(4, '0')}`,
        };
      }),
    );
  }
  await collection.insertOne({
    _id: 'array',
    k: 5000,
    a: [5000],
    nested: { a: [5000] },
    tags: ['target'],
    entries: [{ name: 'target', rank: 5000 }],
    nestedArrays: [[5000]],
    groups: [{ entries: [{ rank: 5000 }] }],
    label: { text: ['value-5000'] },
    title: 'value-5000',
  });
  await collection.insertOne({ _id: 'missing', k: 5001, tags: [] });
  await collection.insertOne({ _id: 'null', k: 5002, a: null, tags: [] });
};

export type FilterIndexProfile =
  'postgresGin' | 'postgresText' | 'postgresValue' | 'sqlite';

const filterIndexingFeatures = {
  'scalar equality': { filter: { a: 4999 }, ids: ['4999'] },
  'scalar equality on an array': { filter: { a: 5000 }, ids: ['array'] },
  'literal array equality': { filter: { a: [5000] }, ids: ['array'] },
  'scalar membership': {
    filter: { a: { $in: [4999, 5000] } },
    ids: ['4999', 'array'],
  },
  'bounded membership': {
    filter: {
      a: {
        $in: [4999, 5000, ...Array.from({ length: 62 }, (_, i) => i + 10_000)],
      },
    },
    ids: ['4999', 'array'],
  },
  'set membership': {
    filter: {
      a: {
        $in: [4999, 5000, ...Array.from({ length: 63 }, (_, i) => i + 10_000)],
      },
    },
    ids: ['4999', 'array'],
  },
  'large scalar membership': {
    filter: {
      a: {
        $in: [
          4999,
          5000,
          ...Array.from({ length: 3000 }, (_, i) => i + 10_000),
        ],
      },
    },
    ids: ['4999', 'array'],
  },
  'large nested membership': {
    filter: {
      'nested.a': {
        $in: [
          4999,
          5000,
          ...Array.from({ length: 3000 }, (_, i) => i + 10_000),
        ],
      },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['4999', 'array'],
  },
  'nested equality': { filter: { nested: { a: 4999 } }, ids: ['4999'] },
  'nested equality on an array': {
    filter: { nested: { a: 5000 } },
    ids: ['array'],
  },
  'nested membership': {
    filter: {
      'nested.a': { $in: [4999, 5000] },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['4999', 'array'],
  },
  'nested numeric range': {
    filter: { 'nested.a': { $gt: 4998 } } as PongoFilter<FilterIndexDocument>,
    ids: ['4999', 'array'],
  },
  'array membership': { filter: { tags: { $in: ['target'] } }, ids: ['array'] },
  'greater than': { filter: { a: { $gt: 4998 } }, ids: ['4999', 'array'] },
  'greater than or equal': {
    filter: { a: { $gte: 4999 } },
    ids: ['4999', 'array'],
  },
  'less than': { filter: { a: { $lt: 1 } }, ids: ['0'] },
  'less than or equal': { filter: { a: { $lte: 0 } }, ids: ['0'] },
  'null equality': { filter: { a: null }, ids: ['missing', 'null'] },
  'existing string range behavior': {
    filter: {
      'label.text': { $gt: 'value-4998' },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['4999', 'array'],
  },
  'top-level string range': {
    filter: { title: { $gt: 'value-4998' } },
    ids: ['4999', 'array'],
  },
  'not equal': { filter: { a: { $ne: 1 } } },
  'not in': { filter: { a: { $nin: [1] } } },
  nor: { filter: { $nor: [{ a: 1 }] } },
  or: { filter: { $or: [{ a: 4999 }, { a: 5000 }] }, ids: ['4999', 'array'] },
  'negation with an indexed condition': {
    filter: { a: 4999, $nor: [{ tags: 'target' }] },
    ids: ['4999'],
  },
  all: { filter: { tags: { $all: ['target'] } }, ids: ['array'] },
  'large all': {
    filter: { a: { $all: Array.from({ length: 1000 }, (_, i) => i) } },
    ids: [],
  },
  'element match': {
    filter: { entries: { $elemMatch: { rank: 5000 } } },
    ids: ['array'],
  },
  'all with an indexed condition': {
    filter: { a: 4999, tags: { $all: ['tag-4999'] } },
    ids: ['4999'],
  },
  'element match with an indexed condition': {
    filter: { a: 4999, entries: { $elemMatch: { rank: 4999 } } },
    ids: ['4999'],
  },
  'size with an indexed condition': {
    filter: { a: 4999, tags: { $size: 1 } },
    ids: ['4999'],
  },
  size: { filter: { tags: { $size: 1 } } },
  'metadata equality': { filter: { _id: '4999' }, ids: ['4999'] },
} satisfies Record<
  string,
  { filter: PongoFilter<FilterIndexDocument>; ids?: string[] }
>;

type IndexTarget =
  'a' | 'nested' | 'label' | 'title' | 'document' | 'primaryKey';
type IndexPlan = IndexTarget | 'scan';
type IndexPlans = [
  postgresGin: IndexPlan,
  postgresText: IndexPlan,
  postgresValue: IndexPlan,
  sqlite: IndexPlan,
];

const filterIndexPlans: Record<
  keyof typeof filterIndexingFeatures,
  IndexPlans
> = {
  'scalar equality': ['document', 'scan', 'a', 'a'],
  'scalar equality on an array': ['document', 'scan', 'a', 'a'],
  'literal array equality': ['document', 'scan', 'a', 'a'],
  'scalar membership': ['document', 'scan', 'a', 'a'],
  'bounded membership': ['document', 'scan', 'a', 'a'],
  'set membership': ['scan', 'scan', 'a', 'a'],
  'large scalar membership': ['scan', 'scan', 'a', 'a'],
  'large nested membership': ['scan', 'scan', 'nested', 'nested'],
  'nested equality': ['document', 'scan', 'nested', 'nested'],
  'nested equality on an array': ['document', 'scan', 'nested', 'nested'],
  'nested membership': ['document', 'scan', 'nested', 'nested'],
  'nested numeric range': ['scan', 'scan', 'nested', 'nested'],
  'array membership': ['document', 'scan', 'scan', 'scan'],
  'greater than': ['scan', 'scan', 'a', 'a'],
  'greater than or equal': ['scan', 'scan', 'a', 'a'],
  'less than': ['scan', 'scan', 'a', 'a'],
  'less than or equal': ['scan', 'scan', 'a', 'a'],
  'null equality': ['document', 'scan', 'a', 'a'],
  'existing string range behavior': ['label', 'label', 'scan', 'label'],
  'top-level string range': ['title', 'title', 'scan', 'title'],
  'not equal': ['scan', 'scan', 'scan', 'scan'],
  'not in': ['scan', 'scan', 'scan', 'scan'],
  nor: ['scan', 'scan', 'scan', 'scan'],
  or: ['document', 'scan', 'a', 'a'],
  'negation with an indexed condition': ['document', 'scan', 'a', 'a'],
  all: ['document', 'scan', 'scan', 'scan'],
  'large all': ['document', 'scan', 'scan', 'a'],
  'element match': ['document', 'scan', 'scan', 'scan'],
  'all with an indexed condition': ['document', 'scan', 'a', 'a'],
  'element match with an indexed condition': ['document', 'scan', 'a', 'a'],
  'size with an indexed condition': ['document', 'scan', 'a', 'a'],
  size: ['scan', 'scan', 'scan', 'scan'],
  'metadata equality': ['primaryKey', 'primaryKey', 'primaryKey', 'primaryKey'],
};

const profileColumn = {
  postgresGin: 0,
  postgresText: 1,
  postgresValue: 2,
  sqlite: 3,
} as const;

const positionalIndexingFeatures = [
  {
    name: 'positional equality fallback',
    filter: { 'nestedArrays.0': 5000 } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
    index: null,
  },
  {
    name: 'positional array equality fallback',
    filter: {
      'nestedArrays.0': { $eq: [5000] },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
    index: null,
  },
  {
    name: 'positional element match fallback',
    filter: {
      'groups.0.entries': { $elemMatch: { rank: 5000 } },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
    index: null,
  },
];

export const filterIndexingCases = (
  profile: FilterIndexProfile,
  tableName: string,
): FilterIndexCase[] => {
  const indexes: Record<IndexTarget, string> = {
    a: `${tableName}_a_idx`,
    nested: `${tableName}_nested_idx`,
    label: `${tableName}_label_idx`,
    title: `${tableName}_title_idx`,
    document: `${tableName}_data_idx`,
    primaryKey:
      profile === 'sqlite'
        ? `sqlite_autoindex_${tableName}_1`
        : `${tableName}_pkey`,
  };
  const cases: FilterIndexCase[] = Object.keys(filterIndexingFeatures).map(
    (name) => {
      const feature = name as keyof typeof filterIndexingFeatures;
      const plan = filterIndexPlans[feature][profileColumn[profile]];
      return {
        name,
        ...filterIndexingFeatures[feature],
        index: plan === 'scan' ? null : indexes[plan],
      };
    },
  );
  return profile === 'sqlite'
    ? cases
    : [...cases, ...positionalIndexingFeatures];
};
