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
  index: string | string[] | null;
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
  | 'postgresGin'
  | 'postgresText'
  | 'postgresValue'
  | 'postgresIndexed'
  | 'sqlite';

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
  'bounded numeric range': {
    filter: { a: { $gte: 2500, $lt: 2502 } },
    ids: ['2500', '2501'],
  },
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
  'bounded string range': {
    filter: { title: { $gte: 'value-2500', $lt: 'value-2502' } },
    ids: ['2500', '2501'],
  },
  'string equality': { filter: { title: 'value-4999' }, ids: ['4999'] },
  'nested string equality': {
    filter: { 'label.text': 'value-5000' } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
  },
  'string membership': {
    filter: { title: { $in: ['value-4999', 'value-5000'] } },
    ids: ['4999', 'array'],
  },
  'embedded document equality': {
    filter: { nested: { $eq: { a: 4999 } } },
    ids: ['4999'],
  },
  'embedded document equality in an array': {
    filter: { entries: { $eq: { name: 'target', rank: 5000 } } },
    ids: ['array'],
  },
  'nested embedded document equality': {
    filter: {
      'groups.entries': { $eq: { rank: 5000 } },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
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
  size: { filter: { tags: { $size: 0 } }, ids: ['missing', 'null'] },
  'metadata equality': { filter: { _id: '4999' }, ids: ['4999'] },
} satisfies Record<
  string,
  { filter: PongoFilter<FilterIndexDocument>; ids?: string[] }
>;

type IndexTarget =
  'a' | 'nested' | 'label' | 'title' | 'tagsSize' | 'document' | 'primaryKey';
type IndexPlan = IndexTarget | IndexTarget[] | 'scan';
type IndexPlans = [
  postgresGin: IndexPlan,
  postgresText: IndexPlan,
  postgresValue: IndexPlan,
  postgresIndexed: IndexPlan,
  sqlite: IndexPlan,
];

const filterIndexPlans: Record<
  keyof typeof filterIndexingFeatures,
  IndexPlans
> = {
  'scalar equality': ['document', 'scan', 'a', ['a', 'document'], 'a'],
  'scalar equality on an array': [
    'document',
    'scan',
    'a',
    ['a', 'document'],
    'a',
  ],
  'literal array equality': ['document', 'scan', 'a', ['a', 'document'], 'a'],
  'scalar membership': ['document', 'scan', 'a', ['a', 'document'], 'a'],
  'bounded membership': ['document', 'scan', 'a', ['a', 'document'], 'a'],
  'set membership': ['scan', 'scan', 'a', 'a', 'a'],
  'large scalar membership': ['scan', 'scan', 'a', 'a', 'a'],
  'large nested membership': ['scan', 'scan', 'nested', 'nested', 'nested'],
  'nested equality': [
    'document',
    'scan',
    'nested',
    ['nested', 'document'],
    'nested',
  ],
  'nested equality on an array': [
    'document',
    'scan',
    'nested',
    ['nested', 'document'],
    'nested',
  ],
  'nested membership': [
    'document',
    'scan',
    'nested',
    ['nested', 'document'],
    'nested',
  ],
  'nested numeric range': ['scan', 'scan', 'nested', 'nested', 'nested'],
  'array membership': ['document', 'scan', 'scan', 'document', 'scan'],
  'greater than': ['scan', 'scan', 'a', 'a', 'a'],
  'greater than or equal': ['scan', 'scan', 'a', 'a', 'a'],
  'less than': ['scan', 'scan', 'a', 'a', 'a'],
  'bounded numeric range': ['scan', 'scan', 'a', 'a', 'a'],
  'less than or equal': ['scan', 'scan', 'a', 'a', 'a'],
  'null equality': ['document', 'scan', 'a', ['a', 'document'], 'a'],
  'existing string range behavior': [
    'label',
    'label',
    'scan',
    'label',
    'label',
  ],
  'top-level string range': ['title', 'title', 'scan', 'title', 'title'],
  'bounded string range': ['title', 'title', 'scan', 'title', 'title'],
  'string equality': ['title', 'title', 'scan', ['title', 'document'], 'title'],
  'nested string equality': [
    ['label', 'document'],
    'label',
    'scan',
    ['label', 'document'],
    'label',
  ],
  'string membership': [
    'title',
    'title',
    'scan',
    ['title', 'document'],
    'title',
  ],
  'embedded document equality': [
    'document',
    'scan',
    'scan',
    'document',
    'scan',
  ],
  'embedded document equality in an array': [
    'document',
    'scan',
    'scan',
    'document',
    'scan',
  ],
  'nested embedded document equality': [
    'document',
    'scan',
    'scan',
    'document',
    'scan',
  ],
  'not equal': ['scan', 'scan', 'scan', 'scan', 'scan'],
  'not in': ['scan', 'scan', 'scan', 'scan', 'scan'],
  nor: ['scan', 'scan', 'scan', 'scan', 'scan'],
  or: ['document', 'scan', 'a', ['a', 'document'], 'a'],
  'negation with an indexed condition': [
    'document',
    'scan',
    'a',
    ['a', 'document'],
    'a',
  ],
  all: ['document', 'scan', 'scan', 'document', 'scan'],
  'large all': ['document', 'scan', 'scan', 'document', 'a'],
  'element match': ['document', 'scan', 'scan', 'document', 'scan'],
  'all with an indexed condition': [
    'document',
    'scan',
    'a',
    ['a', 'document'],
    'a',
  ],
  'element match with an indexed condition': [
    'document',
    'scan',
    'a',
    ['a', 'document'],
    'a',
  ],
  'size with an indexed condition': [
    'document',
    'scan',
    'a',
    ['a', 'document'],
    'a',
  ],
  size: ['scan', 'scan', 'scan', 'tagsSize', 'scan'],
  'metadata equality': [
    'primaryKey',
    'primaryKey',
    'primaryKey',
    'primaryKey',
    'primaryKey',
  ],
};

const profileColumn = {
  postgresGin: 0,
  postgresText: 1,
  postgresValue: 2,
  postgresIndexed: 3,
  sqlite: 4,
} as const;

const positionalIndexingFeatures: (Omit<FilterIndexCase, 'index'> & {
  plans: Partial<Record<FilterIndexProfile, IndexTarget | IndexTarget[]>>;
})[] = [
  {
    name: 'positional equality',
    filter: { 'nestedArrays.0': 5000 } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
    plans: { postgresGin: 'document', postgresIndexed: 'document' },
  },
  {
    name: 'positional array equality',
    filter: {
      'nestedArrays.0': { $eq: [5000] },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
    plans: { postgresGin: 'document', postgresIndexed: 'document' },
  },
  {
    name: 'positional element match',
    filter: {
      'groups.0.entries': { $elemMatch: { rank: 5000 } },
    } as PongoFilter<FilterIndexDocument>,
    ids: ['array'],
    plans: { postgresGin: 'document', postgresIndexed: 'document' },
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
    tagsSize: `${tableName}_tags_size_idx`,
    document: `${tableName}_data_idx`,
    primaryKey:
      profile === 'sqlite'
        ? `sqlite_autoindex_${tableName}_1`
        : `${tableName}_pkey`,
  };
  const indexFor = (plan: IndexPlan) =>
    plan === 'scan'
      ? null
      : Array.isArray(plan)
        ? plan.map((target) => indexes[target])
        : indexes[plan];
  const cases: FilterIndexCase[] = Object.keys(filterIndexingFeatures).map(
    (name) => {
      const feature = name as keyof typeof filterIndexingFeatures;
      return {
        name,
        ...filterIndexingFeatures[feature],
        index: indexFor(filterIndexPlans[feature][profileColumn[profile]]),
      };
    },
  );
  if (profile === 'sqlite') return cases;
  return [
    ...cases,
    ...positionalIndexingFeatures.map(({ plans, ...feature }) => ({
      ...feature,
      index: indexFor(plans[profile] ?? 'scan'),
    })),
  ];
};
