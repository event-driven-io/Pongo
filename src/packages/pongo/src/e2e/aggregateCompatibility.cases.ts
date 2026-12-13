import type { PongoAggregationStage } from '../core';
import type { FilterDatabase } from './filterCompatibility.cases';

export type AggregateDocument = { _id: string } & Record<string, unknown>;

export type AggregateCase = {
  name: string;
  collection: string;
  collections: Record<string, AggregateDocument[]>;
  pipeline: PongoAggregationStage[];
  results: AggregateDocument[];
  ordered?: boolean;
};

export const neverCreatedCollection = 'aggregate_never_created';

const customers: AggregateDocument[] = [
  { _id: 'c1', name: 'Anna', country: 'PL' },
  { _id: 'c2', name: 'Ben', country: 'DE' },
  { _id: 'c3', name: 'Cleo', country: 'PL' },
];

const orders: AggregateDocument[] = [
  { _id: 'o1', customerId: 'c1', productId: 'p1', status: 'paid', total: 10 },
  { _id: 'o2', customerId: 'c1', productId: 'p2', status: 'new', total: 5 },
  { _id: 'o3', customerId: 'c2', productId: 'p1', status: 'paid', total: 7 },
];

const products: AggregateDocument[] = [
  { _id: 'p1', title: 'Pen' },
  { _id: 'p2', title: 'Ink' },
];

const [anna, ben, cleo] = customers as [
  AggregateDocument,
  AggregateDocument,
  AggregateDocument,
];
const [paidByAnna, newByAnna, paidByBen] = orders as [
  AggregateDocument,
  AggregateDocument,
  AggregateDocument,
];
const [pen, ink] = products as [AggregateDocument, AggregateDocument];

const shop = { customers, orders, products };

const ordersOfCustomers: PongoAggregationStage = {
  $lookup: {
    from: 'orders',
    localField: '_id',
    foreignField: 'customerId',
    as: 'orders',
  },
};

const targets: Record<string, AggregateDocument> = {
  string: { _id: 'string', k: 'a' },
  stringArray: { _id: 'stringArray', k: ['a', 'b'] },
  null: { _id: 'null', k: null },
  missing: { _id: 'missing' },
  number: { _id: 'number', k: 1 },
  numericString: { _id: 'numericString', k: '1' },
  numberArray: { _id: 'numberArray', k: [1, 2] },
  object: { _id: 'object', k: { x: 1, y: 2 } },
  emptyArray: { _id: 'emptyArray', k: [] },
  nested: { _id: 'nested', n: { k: 'a' } },
  nestedInArray: { _id: 'nestedInArray', n: [{ k: 'a' }, {}] },
  arrayOfArrays: { _id: 'arrayOfArrays', k: [[1]] },
  boolean: { _id: 'boolean', k: true },
};

const positionalTargets: Record<string, AggregateDocument> = {
  atPosition: { _id: 'atPosition', k: [1, 2] },
  nullAtPosition: { _id: 'nullAtPosition', k: [null, 1] },
  emptyArray: { _id: 'emptyArray', k: [] },
  missing: { _id: 'missing' },
  scalar: { _id: 'scalar', k: 1 },
  documentsAtPosition: { _id: 'documentsAtPosition', k: [{ x: 1 }, { x: 2 }] },
  nullUnderPosition: { _id: 'nullUnderPosition', k: [{ x: null }] },
  missingUnderPosition: { _id: 'missingUnderPosition', k: [{ y: 1 }] },
  arrayAtPosition: { _id: 'arrayAtPosition', k: [[1]] },
  numericField: { _id: 'numericField', k: { '0': 1 } },
};

const matchingCase = (
  name: string,
  probe: Omit<AggregateDocument, '_id'>,
  lookup: { localField: string; foreignField: string },
  matches: string[],
  documents: Record<string, AggregateDocument> = targets,
): AggregateCase => ({
  name,
  collection: 'probes',
  collections: {
    probes: [{ _id: 'probe', ...probe }],
    targets: Object.values(documents),
  },
  pipeline: [{ $lookup: { from: 'targets', ...lookup, as: 'joined' } }],
  results: [
    {
      _id: 'probe',
      ...probe,
      joined: matches.map((id) => documents[id]!),
    },
  ],
});

const byLocalField = { localField: 'l', foreignField: 'k' };

export const aggregateCases: AggregateCase[] = [
  {
    name: 'returns all documents for an empty pipeline',
    collection: 'customers',
    collections: shop,
    pipeline: [],
    results: customers,
  },
  {
    name: 'returns documents matching $match',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $match: { country: 'PL' } }],
    results: [anna, cleo],
  },
  {
    name: 'returns all documents for an empty $match',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $match: {} }],
    results: customers,
  },
  {
    name: 'returns documents matching every $match in a row',
    collection: 'customers',
    collections: shop,
    pipeline: [
      { $match: {} },
      { $match: { country: 'PL' } },
      { $match: { name: 'Cleo' } },
    ],
    results: [cleo],
  },
  {
    name: 'returns documents matching $match by _id',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $match: { _id: 'c2' } }],
    results: [ben],
  },
  {
    name: 'joins documents of another collection with $lookup',
    collection: 'customers',
    collections: shop,
    pipeline: [ordersOfCustomers],
    results: [
      { ...anna, orders: [paidByAnna, newByAnna] },
      { ...ben, orders: [paidByBen] },
      { ...cleo, orders: [] },
    ],
  },
  {
    name: 'joins documents by _id of another collection',
    collection: 'orders',
    collections: shop,
    pipeline: [
      {
        $lookup: {
          from: 'customers',
          localField: 'customerId',
          foreignField: '_id',
          as: 'customer',
        },
      },
    ],
    results: [
      { ...paidByAnna, customer: [anna] },
      { ...newByAnna, customer: [anna] },
      { ...paidByBen, customer: [ben] },
    ],
  },
  {
    name: 'joins an empty array from a collection that does not exist',
    collection: 'customers',
    collections: shop,
    pipeline: [
      {
        $lookup: {
          from: neverCreatedCollection,
          localField: '_id',
          foreignField: 'customerId',
          as: 'orders',
        },
      },
    ],
    results: [
      { ...anna, orders: [] },
      { ...ben, orders: [] },
      { ...cleo, orders: [] },
    ],
  },
  {
    name: 'filters by joined documents with $match after $lookup',
    collection: 'customers',
    collections: shop,
    pipeline: [ordersOfCustomers, { $match: { 'orders.status': 'new' } }],
    results: [{ ...anna, orders: [paidByAnna, newByAnna] }],
  },
  {
    name: 'filters by an empty joined array with $match after $lookup',
    collection: 'customers',
    collections: shop,
    pipeline: [ordersOfCustomers, { $match: { orders: { $size: 0 } } }],
    results: [{ ...cleo, orders: [] }],
  },
  {
    name: 'joins only documents matching $match before $lookup',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $match: { country: 'DE' } }, ordersOfCustomers],
    results: [{ ...ben, orders: [paidByBen] }],
  },
  {
    name: 'joins by a field of documents joined by a previous $lookup',
    collection: 'customers',
    collections: shop,
    pipeline: [
      ordersOfCustomers,
      {
        $lookup: {
          from: 'products',
          localField: 'orders.productId',
          foreignField: '_id',
          as: 'products',
        },
      },
    ],
    results: [
      { ...anna, orders: [paidByAnna, newByAnna], products: [pen, ink] },
      { ...ben, orders: [paidByBen], products: [pen] },
      { ...cleo, orders: [], products: [] },
    ],
  },
  {
    name: 'replaces an existing field with the joined documents',
    collection: 'customers',
    collections: {
      ...shop,
      customers: [{ _id: 'c1', name: 'Anna', orders: 'unknown' }],
    },
    pipeline: [ordersOfCustomers],
    results: [{ _id: 'c1', name: 'Anna', orders: [paidByAnna, newByAnna] }],
  },
  {
    name: 'puts joined documents into an embedded document',
    collection: 'customers',
    collections: {
      ...shop,
      customers: [
        { _id: 'c1', details: { vip: true } },
        { _id: 'c2' },
        { _id: 'c3', details: 'none' },
        { _id: 'c4', details: [{ vip: true }] },
      ],
    },
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          localField: '_id',
          foreignField: 'customerId',
          as: 'details.orders',
        },
      },
    ],
    results: [
      { _id: 'c1', details: { vip: true, orders: [paidByAnna, newByAnna] } },
      { _id: 'c2', details: { orders: [paidByBen] } },
      { _id: 'c3', details: { orders: [] } },
      { _id: 'c4', details: { orders: [] } },
    ],
  },
  {
    name: 'sorts, skips and limits documents after $lookup',
    collection: 'customers',
    collections: shop,
    pipeline: [
      ordersOfCustomers,
      { $sort: { name: -1 } },
      { $skip: 1 },
      { $limit: 1 },
    ],
    results: [{ ...ben, orders: [paidByBen] }],
    ordered: true,
  },
  {
    name: 'skips documents left by $limit',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $sort: { name: 1 } }, { $limit: 2 }, { $skip: 1 }],
    results: [ben],
    ordered: true,
  },
  {
    name: 'skips documents without $limit',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $sort: { name: 1 } }, { $skip: 1 }],
    results: [ben, cleo],
    ordered: true,
  },
  {
    name: 'limits documents with the lowest $limit',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $sort: { name: 1 } }, { $limit: 2 }, { $limit: 1 }],
    results: [anna],
    ordered: true,
  },
  {
    name: 'skips documents of every $skip',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $sort: { name: 1 } }, { $skip: 1 }, { $skip: 1 }],
    results: [cleo],
    ordered: true,
  },
  {
    name: 'filters only documents left by $limit',
    collection: 'customers',
    collections: shop,
    pipeline: [
      { $sort: { name: 1 } },
      { $limit: 2 },
      { $match: { country: 'PL' } },
    ],
    results: [anna],
    ordered: true,
  },
  {
    name: 'keeps the $sort order through later stages',
    collection: 'customers',
    collections: shop,
    pipeline: [
      { $sort: { name: -1 } },
      ordersOfCustomers,
      { $match: { country: 'PL' } },
    ],
    results: [
      { ...cleo, orders: [] },
      { ...anna, orders: [paidByAnna, newByAnna] },
    ],
    ordered: true,
  },
  {
    name: 'keeps the $sort order through two lookups',
    collection: 'customers',
    collections: shop,
    pipeline: [
      { $sort: { name: -1 } },
      { $limit: 2 },
      ordersOfCustomers,
      {
        $lookup: {
          from: 'customers',
          localField: '_id',
          foreignField: '_id',
          as: 'self',
        },
      },
    ],
    results: [
      { ...cleo, orders: [], self: [cleo] },
      { ...ben, orders: [paidByBen], self: [ben] },
    ],
    ordered: true,
  },
  {
    name: 'sorts by many fields',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $sort: { country: 1, name: -1 } }],
    results: [ben, cleo, anna],
    ordered: true,
  },
  {
    name: 'sorts by the last $sort',
    collection: 'customers',
    collections: shop,
    pipeline: [{ $sort: { name: 1 } }, { $sort: { name: -1 } }],
    results: [cleo, ben, anna],
    ordered: true,
  },
  matchingCase(
    'joins equal strings and arrays containing the string',
    { l: 'a' },
    byLocalField,
    ['string', 'stringArray'],
  ),
  matchingCase(
    'joins equal numbers and arrays containing the number',
    { l: 1 },
    byLocalField,
    ['number', 'numberArray'],
  ),
  matchingCase('joins only values of the same type', { l: '1' }, byLocalField, [
    'numericString',
  ]),
  matchingCase(
    'joins null and missing fields for a null local field',
    { l: null },
    byLocalField,
    ['null', 'missing', 'nested', 'nestedInArray'],
  ),
  matchingCase(
    'joins null and missing fields for a missing local field',
    {},
    byLocalField,
    ['null', 'missing', 'nested', 'nestedInArray'],
  ),
  matchingCase(
    'joins null and missing fields for an empty array local field',
    { l: [] },
    byLocalField,
    ['null', 'missing', 'nested', 'nestedInArray'],
  ),
  matchingCase(
    'joins each element of an array local field',
    { l: ['a', 1] },
    byLocalField,
    ['string', 'stringArray', 'number', 'numberArray'],
  ),
  matchingCase(
    'joins null and missing fields for a null element of an array local field',
    { l: ['b', null] },
    byLocalField,
    ['stringArray', 'null', 'missing', 'nested', 'nestedInArray'],
  ),
  matchingCase(
    'joins arrays containing an array element of an array local field',
    { l: [[1]] },
    byLocalField,
    ['arrayOfArrays'],
  ),
  matchingCase(
    'joins only booleans for a boolean local field',
    { l: true },
    byLocalField,
    ['boolean'],
  ),
  matchingCase(
    'joins only booleans for a boolean element of an array local field',
    { o: [{ p: true }, { q: 1 }] },
    { localField: 'o.p', foreignField: 'k' },
    ['boolean'],
  ),
  matchingCase(
    'joins equal embedded documents',
    { l: { x: 1, y: 2 } },
    byLocalField,
    ['object'],
  ),
  matchingCase(
    'joins by a nested foreign field',
    { l: 'a' },
    { localField: 'l', foreignField: 'n.k' },
    ['nested', 'nestedInArray'],
  ),
  matchingCase(
    'joins nested foreign fields missing in any array element for a missing local field',
    {},
    { localField: 'l', foreignField: 'n.k' },
    [
      'string',
      'stringArray',
      'null',
      'missing',
      'number',
      'numericString',
      'numberArray',
      'object',
      'emptyArray',
      'nestedInArray',
      'arrayOfArrays',
      'boolean',
    ],
  ),
  matchingCase(
    'joins values of a local field inside an array of documents',
    { o: [{ p: 'a' }, { p: 1 }, { q: 2 }] },
    { localField: 'o.p', foreignField: 'k' },
    ['string', 'stringArray', 'number', 'numberArray'],
  ),
  {
    name: 'joins by the value at a position or under a numeric field of a positional foreign field',
    collection: 'probes',
    collections: {
      probes: [{ _id: 'probe', l: 1 }],
      targets: [
        { _id: 'atPosition', k: [1, 2] },
        { _id: 'arrayAtPosition', k: [[1]] },
        { _id: 'atOtherPosition', k: [2, 1] },
        { _id: 'numericFieldInArray', k: [2, { '0': 1 }] },
        { _id: 'arrayUnderNumericField', k: { '0': [1] } },
      ],
    },
    pipeline: [
      {
        $lookup: {
          from: 'targets',
          localField: 'l',
          foreignField: 'k.0',
          as: 'joined',
        },
      },
    ],
    results: [
      {
        _id: 'probe',
        l: 1,
        joined: [
          { _id: 'atPosition', k: [1, 2] },
          { _id: 'numericFieldInArray', k: [2, { '0': 1 }] },
          { _id: 'arrayUnderNumericField', k: { '0': [1] } },
        ],
      },
    ],
  },
  matchingCase(
    'joins null and missing values at a position for a null local field',
    { l: null },
    { localField: 'l', foreignField: 'k.0' },
    [
      'nullAtPosition',
      'missing',
      'scalar',
      'documentsAtPosition',
      'nullUnderPosition',
      'missingUnderPosition',
    ],
    positionalTargets,
  ),
  matchingCase(
    'joins null and missing values at a position for a missing local field',
    {},
    { localField: 'l', foreignField: 'k.0' },
    [
      'nullAtPosition',
      'missing',
      'scalar',
      'documentsAtPosition',
      'nullUnderPosition',
      'missingUnderPosition',
    ],
    positionalTargets,
  ),
  matchingCase(
    'joins by a field of the document at a position',
    { l: 1 },
    { localField: 'l', foreignField: 'k.0.x' },
    ['documentsAtPosition'],
    positionalTargets,
  ),
  matchingCase(
    'joins null and missing fields of the document at a position for a null local field',
    { l: null },
    { localField: 'l', foreignField: 'k.0.x' },
    [
      'documentsAtPosition',
      'missing',
      'missingUnderPosition',
      'nullUnderPosition',
      'numericField',
      'scalar',
    ],
    positionalTargets,
  ),
  matchingCase(
    'joins by the value at a later position',
    { l: 1 },
    { localField: 'l', foreignField: 'k.1' },
    ['nullAtPosition'],
    positionalTargets,
  ),
  matchingCase(
    'joins by the value at a position inside an array at a position',
    { l: 1 },
    { localField: 'l', foreignField: 'k.0.0' },
    ['arrayAtPosition'],
    positionalTargets,
  ),
  matchingCase(
    'joins by the elements at a position of a positional local field',
    { l: [[1], { '0': 'a' }] },
    { localField: 'l.0', foreignField: 'k' },
    ['number', 'numberArray'],
  ),
  matchingCase(
    'joins by the value under a numeric field of a positional local field',
    { l: { '0': ['a'] } },
    { localField: 'l.0', foreignField: 'k' },
    ['string', 'stringArray'],
  ),
  matchingCase(
    'joins by the embedded document at a position of a positional local field',
    { l: [{ '0': 'a' }, { x: 1, y: 2 }] },
    { localField: 'l.0', foreignField: 'k' },
    [],
  ),
  {
    name: 'replaces the documents of an earlier $lookup with a nested as',
    collection: 'customers',
    collections: shop,
    pipeline: [
      ordersOfCustomers,
      {
        $lookup: {
          from: 'orders',
          localField: '_id',
          foreignField: 'customerId',
          as: 'orders.all',
        },
      },
    ],
    results: [
      { ...anna, orders: { all: [paidByAnna, newByAnna] } },
      { ...ben, orders: { all: [paidByBen] } },
      { ...cleo, orders: { all: [] } },
    ],
  },
];

export const indexedTargets = 'indexed_targets';

export const declaredIndexCases: AggregateCase[] = aggregateCases
  .filter(({ collections }) => 'targets' in collections)
  .map(
    ({
      name,
      collections: { targets, ...collections },
      pipeline,
      ...testCase
    }) => ({
      ...testCase,
      name: `${name} through a declared index`,
      collections: { ...collections, [indexedTargets]: targets! },
      pipeline: pipeline.map((stage) =>
        '$lookup' in stage
          ? { $lookup: { ...stage.$lookup, from: indexedTargets } }
          : stage,
      ),
    }),
  );

export const knownDifferenceCases: (AggregateCase & {
  mongoDB: AggregateDocument[];
  database: FilterDatabase;
})[] = [
  {
    ...matchingCase(
      'joins embedded documents with fields in another order on PostgreSQL',
      { l: { y: 2, x: 1 } },
      byLocalField,
      ['object'],
    ),
    mongoDB: [{ _id: 'probe', l: { y: 2, x: 1 }, joined: [] }],
    database: 'PostgreSQL',
  },
];

export const unsupportedPipelines: {
  name: string;
  pipeline: unknown[];
}[] = [
  { name: '$group', pipeline: [{ $group: { _id: '$country' } }] },
  { name: '$project', pipeline: [{ $project: { name: 1 } }] },
  { name: '$unwind', pipeline: [{ $unwind: '$orders' }] },
  {
    name: '$lookup with pipeline',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          pipeline: [{ $match: { status: 'paid' } }],
          as: 'orders',
        },
      },
    ],
  },
  {
    name: '$lookup with let and pipeline',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          let: { id: '$_id' },
          pipeline: [{ $match: { $expr: { $eq: ['$customerId', '$$id'] } } }],
          as: 'orders',
        },
      },
    ],
  },
  {
    name: '$lookup with localField, foreignField and pipeline',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          localField: '_id',
          foreignField: 'customerId',
          pipeline: [{ $match: { status: 'paid' } }],
          as: 'orders',
        },
      },
    ],
  },
];

export const invalidPipelines: {
  name: string;
  pipeline: unknown[];
  message: string;
}[] = [
  {
    name: 'a stage with two fields',
    pipeline: [{ $match: {}, $limit: 1 }],
    message:
      'A pipeline stage specification object must contain exactly one field.',
  },
  {
    name: 'a null $match',
    pipeline: [{ $match: null }],
    message: 'the match filter must be an expression in an object',
  },
  {
    name: 'a $limit that is not a number',
    pipeline: [{ $limit: '1' }],
    message:
      'invalid argument to $limit stage: Expected a number in: $limit: "1"',
  },
  {
    name: '$limit of 0',
    pipeline: [{ $limit: 0 }],
    message: 'the limit must be positive',
  },
  {
    name: 'a negative $limit',
    pipeline: [{ $limit: -1 }],
    message:
      'invalid argument to $limit stage: Expected a non-negative number in: $limit: -1',
  },
  {
    name: 'a fractional $limit',
    pipeline: [{ $limit: 1.5 }],
    message:
      'invalid argument to $limit stage: Expected an integer: $limit: 1.5',
  },
  {
    name: 'a negative $skip',
    pipeline: [{ $skip: -1 }],
    message:
      'invalid argument to $skip stage: Expected a non-negative number in: $skip: -1',
  },
  {
    name: 'a fractional $skip',
    pipeline: [{ $skip: 1.5 }],
    message: 'invalid argument to $skip stage: Expected an integer: $skip: 1.5',
  },
  {
    name: 'a null $sort',
    pipeline: [{ $sort: null }],
    message: 'the $sort key specification must be an object',
  },
  {
    name: 'an empty $sort',
    pipeline: [{ $sort: {} }],
    message: '$sort stage must have at least one sort key',
  },
  {
    name: 'a $sort direction other than 1 or -1',
    pipeline: [{ $sort: { name: 2 } }],
    message:
      '$sort key ordering must be 1 (for ascending) or -1 (for descending)',
  },
  {
    name: '$lookup without as',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          localField: '_id',
          foreignField: 'customerId',
        },
      },
    ],
    message: "BSON field '$lookup.as' is missing but a required field",
  },
  {
    name: '$lookup without foreignField',
    pipeline: [
      { $lookup: { from: 'orders', localField: '_id', as: 'orders' } },
    ],
    message:
      "$lookup requires both or neither of 'localField' and 'foreignField' to be specified",
  },
  {
    name: '$lookup without localField',
    pipeline: [
      { $lookup: { from: 'orders', foreignField: 'customerId', as: 'orders' } },
    ],
    message:
      "$lookup requires both or neither of 'localField' and 'foreignField' to be specified",
  },
  {
    name: '$lookup with only from and as',
    pipeline: [{ $lookup: { from: 'orders', as: 'orders' } }],
    message:
      "$lookup requires both or neither of 'localField' and 'foreignField' to be specified",
  },
  {
    name: '$lookup that is not an object',
    pipeline: [{ $lookup: 'orders' }],
    message:
      'the $lookup stage specification must be an object, but found string',
  },
  {
    name: 'a null $lookup',
    pipeline: [{ $lookup: null }],
    message:
      'the $lookup stage specification must be an object, but found null',
  },
  {
    name: '$lookup with from that is not a string',
    pipeline: [
      {
        $lookup: {
          from: 1,
          localField: '_id',
          foreignField: 'customerId',
          as: 'orders',
        },
      },
    ],
    message: "$lookup 'from' field must be a string, but found int",
  },
  {
    name: '$lookup with as that is not a string',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          localField: '_id',
          foreignField: 'customerId',
          as: 1,
        },
      },
    ],
    message:
      "BSON field '$lookup.as' is the wrong type 'int', expected type 'string'",
  },
  {
    name: '$lookup with localField that is not a string',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          localField: 1,
          foreignField: 'customerId',
          as: 'orders',
        },
      },
    ],
    message:
      "BSON field '$lookup.localField' is the wrong type 'int', expected type 'string'",
  },
  {
    name: '$lookup with foreignField that is not a string',
    pipeline: [
      {
        $lookup: {
          from: 'orders',
          localField: '_id',
          foreignField: 1,
          as: 'orders',
        },
      },
    ],
    message:
      "BSON field '$lookup.foreignField' is the wrong type 'int', expected type 'string'",
  },
  {
    name: '$lookup without from',
    pipeline: [
      {
        $lookup: {
          localField: '_id',
          foreignField: 'customerId',
          as: 'orders',
        },
      },
    ],
    message: "must specify 'pipeline' when 'from' is empty",
  },
];
