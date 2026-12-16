import { DataError } from '../../errors';
import { TypeId, type typeIdKey } from '../../typeId';
import type { AnySQLToken } from './sqlToken';

export const SQLTokenTypeId = TypeId<AnySQLToken>('dumbo:SQLToken');

type SQLTokenProps<SQLTokenType extends AnySQLToken> = Omit<
  SQLTokenType,
  'sqlTokenType' | typeof typeIdKey
>;

/* @__NO_SIDE_EFFECTS__ */
export const sqlToken = <
  SQLTokenType extends AnySQLToken,
  TInput = keyof SQLTokenProps<SQLTokenType> extends never
    ? void
    : SQLTokenProps<SQLTokenType>,
>(
  sqlTokenType: SQLTokenType['sqlTokenType'],
  map?: (input: TInput) => SQLTokenProps<SQLTokenType>,
) => {
  const factory = (input: TInput): SQLTokenType => {
    let props: SQLTokenProps<SQLTokenType>;

    if (map !== undefined) {
      props = map(input);
    } else if (input === undefined || input === null) {
      props = {} as SQLTokenProps<SQLTokenType>;
    } else if (typeof input === 'object' && !Array.isArray(input)) {
      // If input is already an object (but not array), spread it
      props = input as SQLTokenProps<SQLTokenType>;
    } else {
      throw new DataError(
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        `Cannot create SQLToken of type ${sqlTokenType} with input: ${input}`,
      );
    }

    return SQLTokenTypeId.from({
      sqlTokenType: sqlTokenType,
      [sqlTokenType]: true,
      ...props,
    }) as SQLTokenType;
  };

  const check = (token: unknown): token is SQLTokenType =>
    isSQLToken(token) && token.sqlTokenType === sqlTokenType;

  return { from: factory, check: check, type: sqlTokenType };
};

export const isSQLToken = <SQLTokenType extends AnySQLToken>(
  token: unknown,
): token is SQLTokenType => SQLTokenTypeId.check(token);
