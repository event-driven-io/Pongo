import { DataError, NotRegisteredError } from '../../errors';
import type { JSONSerializer } from '../../serializer';
import type { ParametrizedSQLBuilder } from '../parametrizedSQL';
import { isTokenizedSQL, TokenizedSQL } from '../tokenizedSQL';
import { SQLToken, type AnySQLToken } from '../tokens';
import type { SQLValueMapper } from '../valueMappers';
import type { SQLProcessorsReadonlyRegistry } from './sqlProcessorRegistry';

export type SQLProcessorContext = {
  mapper: SQLValueMapper;
  builder: ParametrizedSQLBuilder;
  processorsRegistry: SQLProcessorsReadonlyRegistry;
  serializer: JSONSerializer;
};

export type SQLProcessor<Token extends AnySQLToken = AnySQLToken> = {
  canHandle: Token['sqlTokenType'];
  handle: (value: Token, context: SQLProcessorContext) => void;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySQLProcessor = SQLProcessor<any>;

export type SQLProcessorOptions<Token extends AnySQLToken = AnySQLToken> = {
  canHandle: Token['sqlTokenType'];
  handle: (value: Token, context: SQLProcessorContext) => void;
};

/* @__NO_SIDE_EFFECTS__ */
export const SQLProcessor = <Token extends AnySQLToken = AnySQLToken>(
  options: SQLProcessorOptions<Token>,
): SQLProcessor<Token> => options;

export const processSQLToken = (
  token: AnySQLToken,
  context: SQLProcessorContext,
): void => {
  if (!SQLToken.check(token))
    throw new DataError('Expected an SQL token built by Dumbo');

  const processor = context.processorsRegistry.get(token.sqlTokenType);
  if (processor === null)
    throw new NotRegisteredError(
      `No SQL processor registered for token type: ${token.sqlTokenType}`,
    );

  processor.handle(token, context);
};

export const processSQL = (
  sql: TokenizedSQL,
  context: SQLProcessorContext,
): void => {
  if (!isTokenizedSQL(sql)) throw new DataError('Expected SQL built by Dumbo');

  let tokenIndex = 0;
  for (const chunk of sql.sqlChunks) {
    if (chunk === TokenizedSQL.paramPlaceholder)
      processSQLToken(sql.sqlTokens[tokenIndex++]!, context);
    else context.builder.addSQL(chunk);
  }
};
