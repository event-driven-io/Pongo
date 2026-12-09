type HasAtMostCharacters<
  Name extends string,
  Limit extends number,
  Counted extends unknown[] = [],
> = Counted['length'] extends Limit
  ? Name extends ''
    ? true
    : false
  : Name extends `${string}${infer Rest}`
    ? HasAtMostCharacters<Rest, Limit, [...Counted, unknown]>
    : true;

export type SQLObjectName<Name extends string> = Name &
  (string extends Name
    ? unknown
    : HasAtMostCharacters<Name, 63> extends true
      ? unknown
      : {
          error: `Name "${Name}" is longer than the 63 characters PostgreSQL keeps`;
        });
