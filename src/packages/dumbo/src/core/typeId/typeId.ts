export const typeIdKey: unique symbol = Symbol.for('@event-driven-io/typeId');

export type TypeIdName = `${string}:${string}`;

export type TypeId<Name extends TypeIdName> = { readonly [typeIdKey]: Name };

/* @__NO_SIDE_EFFECTS__ */
export const TypeId = <T extends TypeId<TypeIdName>>(
  name: T[typeof typeIdKey],
) => ({
  name,
  from: (props: Omit<T, typeof typeIdKey>): T =>
    ({ ...props, [typeIdKey]: name }) as unknown as T,
  check: (value: unknown): value is T =>
    typeof value === 'object' &&
    value !== null &&
    (value as Partial<TypeId<TypeIdName>>)[typeIdKey] === name,
});
