import { describe, expectTypeOf, it } from 'vitest';
import type { Collection } from '../../shim';
import type { PongoCollection, PongoDocument } from './operations';

type NativeCollection = PongoCollection<PongoDocument>;
type ShimCollection = Collection<PongoDocument>;

describe('typing collection counts', () => {
  it('allows native counts to preserve database number and bigint values', () => {
    expectTypeOf<
      ReturnType<NativeCollection['countDocuments']>
    >().toEqualTypeOf<Promise<number | bigint>>();

    type Updated = Awaited<ReturnType<NativeCollection['updateOne']>>;
    expectTypeOf<Updated['matchedCount']>().toEqualTypeOf<number | bigint>();
    expectTypeOf<Updated['modifiedCount']>().toEqualTypeOf<number | bigint>();

    type Replaced = Awaited<ReturnType<NativeCollection['replaceOne']>>;
    expectTypeOf<Replaced['matchedCount']>().toEqualTypeOf<number | bigint>();
    expectTypeOf<Replaced['modifiedCount']>().toEqualTypeOf<number | bigint>();

    type Deleted = Awaited<ReturnType<NativeCollection['deleteOne']>>;
    expectTypeOf<Deleted['matchedCount']>().toEqualTypeOf<number | bigint>();
    expectTypeOf<Deleted['deletedCount']>().toEqualTypeOf<number | bigint>();
  });

  it('keeps native deleteMany counts as numbers', () => {
    type Deleted = Awaited<ReturnType<NativeCollection['deleteMany']>>;
    expectTypeOf<Deleted['matchedCount']>().toEqualTypeOf<number>();
    expectTypeOf<Deleted['deletedCount']>().toEqualTypeOf<number>();
  });

  it('keeps MongoDB shim counts as numbers', () => {
    for (const _method of [
      'countDocuments',
      'estimatedDocumentCount',
      'count',
    ] as const) {
      expectTypeOf<ReturnType<ShimCollection[typeof _method]>>().toEqualTypeOf<
        Promise<number>
      >();
    }

    for (const _method of ['updateOne', 'replaceOne'] as const) {
      type Result = Awaited<ReturnType<ShimCollection[typeof _method]>>;
      expectTypeOf<Result['matchedCount']>().toEqualTypeOf<number>();
      expectTypeOf<Result['modifiedCount']>().toEqualTypeOf<number>();
    }

    type Deleted = Awaited<ReturnType<ShimCollection['deleteOne']>>;
    expectTypeOf<Deleted['deletedCount']>().toEqualTypeOf<number>();

    type DeletedMany = Awaited<ReturnType<ShimCollection['deleteMany']>>;
    expectTypeOf<DeletedMany['deletedCount']>().toEqualTypeOf<number>();
  });
});
