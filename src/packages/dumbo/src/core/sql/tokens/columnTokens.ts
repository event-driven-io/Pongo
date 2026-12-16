import { DataError } from '../../errors';
import type { typeIdKey } from '../../typeId';
import { SQLToken, type AnySQLToken } from './sqlToken';
import { sqlToken, SQLTokenTypeId } from './sqlTokenFactory';

export type JSONValueType =
  Record<string, unknown> | Array<unknown> | string | number | boolean | null;

export type JSONValueTypeName =
  | 'value_type:json:object'
  | 'value_type:json:array'
  | 'value_type:json:string'
  | 'value_type:json:number'
  | 'value_type:json:boolean'
  | 'value_type:json:null';

export type JavaScriptValueType =
  | Record<string, unknown>
  | Array<unknown>
  | string
  | number
  | boolean
  | null
  | undefined
  | Date
  | bigint;

export type JavaScriptValueTypeName =
  | 'value_type:js:object'
  | 'value_type:js:array'
  | 'value_type:js:string'
  | 'value_type:js:number'
  | 'value_type:js:boolean'
  | 'value_type:js:null'
  | 'value_type:js:undefined'
  | 'value_type:js:date'
  | 'value_type:js:bigint';

export type JavaScriptValueTypeToNameMap = {
  [
    K in JavaScriptValueType as K extends Record<string, unknown>
      ? 'value_type:js:object'
      : K extends Array<unknown>
        ? 'value_type:js:array'
        : K extends string
          ? 'value_type:js:string'
          : K extends number
            ? 'value_type:js:number'
            : K extends boolean
              ? 'value_type:js:boolean'
              : K extends null
                ? 'value_type:js:null'
                : K extends undefined
                  ? 'value_type:js:undefined'
                  : K extends Date
                    ? 'value_type:js:date'
                    : K extends bigint
                      ? 'value_type:js:bigint'
                      : never
  ]: K;
};

// TODO: Use URNs for sqltoken
export type ColumnTypeToken<
  JSValueTypeName extends JavaScriptValueTypeName = JavaScriptValueTypeName,
  ColumnTypeName extends string = string,
  TProps extends Omit<Record<string, unknown>, 'sqlTokenType'> | undefined =
    Omit<Record<string, unknown>, 'sqlTokenType'> | undefined,
  ValueType = undefined,
> = SQLToken<`SQL_COLUMN_${ColumnTypeName}`, TProps> & {
  __brand: ValueType extends undefined
    ? JavaScriptValueTypeToNameMap[JSValueTypeName]
    : ValueType;
  jsTypeName: JSValueTypeName;
};

type ColumnTypeTokenProps<SQLTokenType extends AnyColumnTypeToken> = Omit<
  SQLTokenType,
  'sqlTokenType' | '__brand' | 'jsTypeName' | typeof typeIdKey
>;

/* @__NO_SIDE_EFFECTS__ */
export const ColumnTypeToken = <
  SQLTokenType extends AnyColumnTypeToken,
  TInput = keyof ColumnTypeTokenProps<SQLTokenType> extends never
    ? void
    : ColumnTypeTokenProps<SQLTokenType>,
>(
  sqlTokenType: SQLTokenType['sqlTokenType'],
  jsTypeName: SQLTokenType['jsTypeName'],
  map?: (input: TInput) => ColumnTypeTokenProps<SQLTokenType>,
) => {
  const factory = (input: TInput): SQLTokenType => {
    let props: ColumnTypeTokenProps<SQLTokenType>;

    if (map !== undefined) {
      props = map(input);
    } else if (input === undefined || input === null) {
      props = {} as ColumnTypeTokenProps<SQLTokenType>;
    } else if (typeof input === 'object' && !Array.isArray(input)) {
      // If input is already an object (but not array), spread it
      props = input as ColumnTypeTokenProps<SQLTokenType>;
    } else {
      throw new DataError(
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        `Cannot create SQLToken of type ${sqlTokenType} with input: ${input}`,
      );
    }

    return SQLTokenTypeId.from({
      sqlTokenType: sqlTokenType,
      [sqlTokenType]: true,
      jsTypeName,
      ...props,
    }) as SQLTokenType;
  };

  const check = (token: unknown): token is SQLTokenType =>
    SQLToken.check(token) && token.sqlTokenType === sqlTokenType;

  return { from: factory, check: check, type: sqlTokenType };
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyColumnTypeToken = ColumnTypeToken<any, string, any>;

export type SerialToken = ColumnTypeToken<'value_type:js:number', 'SERIAL'>;
export const SerialToken = ColumnTypeToken<SerialToken>(
  'SQL_COLUMN_SERIAL',
  'value_type:js:number',
);

export type BigSerialToken = ColumnTypeToken<
  'value_type:js:bigint',
  'BIGSERIAL'
>;
export const BigSerialToken = ColumnTypeToken<BigSerialToken>(
  'SQL_COLUMN_BIGSERIAL',
  'value_type:js:bigint',
);

export type IntegerToken = ColumnTypeToken<'value_type:js:number', 'INTEGER'>;
export const IntegerToken = ColumnTypeToken<IntegerToken>(
  'SQL_COLUMN_INTEGER',
  'value_type:js:number',
);

export type DoubleToken = ColumnTypeToken<'value_type:js:number', 'DOUBLE'>;
export const DoubleToken = ColumnTypeToken<DoubleToken>(
  'SQL_COLUMN_DOUBLE',
  'value_type:js:number',
);

export type NumericToken = ColumnTypeToken<'value_type:js:number', 'NUMERIC'>;
export const NumericToken = ColumnTypeToken<NumericToken>(
  'SQL_COLUMN_NUMERIC',
  'value_type:js:number',
);

export type BigIntegerToken = ColumnTypeToken<'value_type:js:bigint', 'BIGINT'>;
export const BigIntegerToken = ColumnTypeToken<BigIntegerToken>(
  'SQL_COLUMN_BIGINT',
  'value_type:js:bigint',
);

export type TextToken = ColumnTypeToken<'value_type:js:string', 'TEXT'>;
export const TextToken = ColumnTypeToken<TextToken>(
  'SQL_COLUMN_TEXT',
  'value_type:js:string',
);

export type BooleanToken = ColumnTypeToken<'value_type:js:boolean', 'BOOLEAN'>;
export const BooleanToken = ColumnTypeToken<BooleanToken>(
  'SQL_COLUMN_BOOLEAN',
  'value_type:js:boolean',
);

export type JSONToken<ValueType = JSONValueType> = ColumnTypeToken<
  'value_type:js:object',
  'JSON',
  undefined,
  ValueType
>;

export const JSONToken = {
  type: 'SQL_COLUMN_JSON',
  from: <ValueType = JSONValueType>(): JSONToken<ValueType> =>
    SQLTokenTypeId.from({
      sqlTokenType: 'SQL_COLUMN_JSON',
      SQL_COLUMN_JSON: true,
      jsTypeName: 'value_type:js:object',
    } as Omit<AnySQLToken, typeof typeIdKey>) as JSONToken<ValueType>,
  check: <ValueType = JSONValueType>(
    token: unknown,
  ): token is JSONToken<ValueType> =>
    SQLToken.check(token) && token.sqlTokenType === 'SQL_COLUMN_JSON',
};

export type JSONBToken<
  ValueType extends Record<string, unknown> = Record<string, unknown>,
> = ColumnTypeToken<'value_type:js:object', 'JSONB', undefined, ValueType>;

export const JSONBToken = {
  type: 'SQL_COLUMN_JSONB',
  from: <
    ValueType extends Record<string, unknown> = Record<string, unknown>,
  >(): JSONBToken<ValueType> => {
    return SQLTokenTypeId.from({
      sqlTokenType: 'SQL_COLUMN_JSONB',
      ['SQL_COLUMN_JSONB']: true,
    } as Omit<AnySQLToken, typeof typeIdKey>) as JSONBToken<ValueType>;
  },
  check: <ValueType extends Record<string, unknown> = Record<string, unknown>>(
    token: unknown,
  ): token is JSONBToken<ValueType> =>
    SQLToken.check(token) && token.sqlTokenType === 'SQL_COLUMN_JSONB',
};

export type TimestampToken = ColumnTypeToken<'value_type:js:date', 'TIMESTAMP'>;
export const TimestampToken = ColumnTypeToken<TimestampToken>(
  'SQL_COLUMN_TIMESTAMP',
  'value_type:js:date',
);

export type TimestamptzToken = ColumnTypeToken<
  'value_type:js:date',
  'TIMESTAMPTZ'
>;
export const TimestamptzToken = ColumnTypeToken<TimestamptzToken>(
  'SQL_COLUMN_TIMESTAMPTZ',
  'value_type:js:date',
);

export type VarcharToken = ColumnTypeToken<
  'value_type:js:string',
  'VARCHAR',
  { length: number | 'max' }
>;
export const VarcharToken = ColumnTypeToken<VarcharToken, number | 'max'>(
  'SQL_COLUMN_VARCHAR',
  'value_type:js:string',
  (length?: number | 'max') =>
    ({
      length: length ?? 'max',
      jsTypeName: 'value_type:js:string',
    }) as Omit<VarcharToken, 'sqlTokenType' | typeof typeIdKey>,
);

export type NotNullableSQLColumnTokenProps<
  ColumnType extends AnyColumnTypeToken | string = AnyColumnTypeToken | string,
> =
  | {
      name: string;
      type: ColumnType;
      notNull: true;
      unique?: boolean;
      primaryKey?: boolean;
      default?: SQLColumnDefault<ColumnType>;
    }
  | {
      name: string;
      type: ColumnType;
      notNull?: false;
      unique?: boolean;
      primaryKey: never;
      default?: SQLColumnDefault<ColumnType>;
    };

export type NullableSQLColumnTokenProps<
  ColumnType extends AnyColumnTypeToken | string = AnyColumnTypeToken | string,
> = {
  name: string;
  type: ColumnType;
  notNull?: false;
  unique?: boolean;
  primaryKey?: false;
  default?: SQLColumnDefault<ColumnType>;
};

export type SQLColumnDefault<ColumnType extends AnyColumnTypeToken | string> =
  | (ColumnType extends AnyColumnTypeToken
      ? ColumnType['__brand']
      : JavaScriptValueType)
  | SQLToken;

export type SQLColumnToken<
  ColumnType extends AnyColumnTypeToken | string = AnyColumnTypeToken | string,
> = SQLToken<
  'SQL_COLUMN',
  | NotNullableSQLColumnTokenProps<ColumnType>
  | NullableSQLColumnTokenProps<ColumnType>
>;

export type AutoIncrementSQLColumnToken = ColumnTypeToken<
  'value_type:js:bigint',
  'AUTO_INCREMENT',
  {
    primaryKey: boolean;
    bigint?: boolean;
  },
  bigint
>;
export const AutoIncrementSQLColumnToken =
  ColumnTypeToken<AutoIncrementSQLColumnToken>(
    'SQL_COLUMN_AUTO_INCREMENT',
    'value_type:js:bigint',
  );

export const SQLColumnTypeTokens = {
  AutoIncrement: AutoIncrementSQLColumnToken,
  BigInteger: BigIntegerToken,
  BigSerial: BigSerialToken,
  Boolean: BooleanToken,
  Double: DoubleToken,
  Integer: IntegerToken,
  Numeric: NumericToken,
  JSON: JSONToken,
  JSONB: JSONBToken,
  Serial: SerialToken,
  Text: TextToken,
  Timestamp: TimestampToken,
  Timestamptz: TimestamptzToken,
  Varchar: VarcharToken,
};

export type SQLColumnTypeTokens = {
  AutoIncrement: AutoIncrementSQLColumnToken;
  BigInteger: BigIntegerToken;
  BigSerial: BigSerialToken;
  Boolean: BooleanToken;
  Double: DoubleToken;
  Integer: IntegerToken;
  Numeric: NumericToken;
  JSON: JSONToken;
  JSONB: JSONBToken;
  Serial: SerialToken;
  Text: TextToken;
  Timestamp: TimestampToken;
  Timestamptz: TimestamptzToken;
  Varchar: VarcharToken;
};

export const SQLColumnTypeTokensFactory = {
  get AutoIncrement() {
    return AutoIncrementSQLColumnToken.from;
  },
  get BigInteger() {
    return BigIntegerToken.from();
  },
  get BigSerial() {
    return BigSerialToken.from();
  },
  get Boolean() {
    return BooleanToken.from();
  },
  get Double() {
    return DoubleToken.from();
  },
  get Integer() {
    return IntegerToken.from();
  },
  get Numeric() {
    return NumericToken.from();
  },
  get JSON() {
    return JSONToken.from;
  },
  get JSONB() {
    return JSONBToken.from;
  },
  get Serial() {
    return SerialToken.from();
  },
  get Text() {
    return TextToken.from();
  },
  get Timestamp() {
    return TimestampToken.from();
  },
  get Timestamptz() {
    return TimestamptzToken.from();
  },
  get Varchar() {
    return VarcharToken.from;
  },
};

export type DefaultSQLColumnToken =
  | AutoIncrementSQLColumnToken
  | SerialToken
  | BigSerialToken
  | BooleanToken
  | DoubleToken
  | IntegerToken
  | NumericToken
  | JSONToken
  | JSONBToken
  | BigIntegerToken
  | TextToken
  | TimestampToken
  | TimestamptzToken
  | VarcharToken;

export const SQLColumnToken = sqlToken<SQLColumnToken>('SQL_COLUMN');
