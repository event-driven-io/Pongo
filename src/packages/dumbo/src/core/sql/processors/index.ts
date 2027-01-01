import {
  CastProcessor,
  CreateSchemaProcessor,
  CreateTableProcessor,
  DropIndexProcessor,
  ExpandArrayProcessor,
  ExpandSQLInProcessor,
  FormatIdentifierProcessor,
  ImmutableTimestampFunctionsProcessor,
  IndexReferenceProcessor,
  LikeProcessor,
  MapLiteralProcessor,
  RenameIndexProcessor,
  RenameTableProcessor,
  TableReferenceProcessor,
} from './defaultProcessors';
import { SQLProcessorsRegistry } from './sqlProcessorRegistry';

export * from './columnProcessors';
export * from './defaultProcessors';
export * from './sqlProcessor';
export * from './sqlProcessorRegistry';

declare global {
  var defaultProcessorsRegistry: ReturnType<typeof SQLProcessorsRegistry>;
}

const globalDefaultProcessorsRegistry = () =>
  (globalThis.defaultProcessorsRegistry =
    globalThis.defaultProcessorsRegistry ??
    SQLProcessorsRegistry().register(
      FormatIdentifierProcessor,
      MapLiteralProcessor,
      ExpandArrayProcessor,
      ExpandSQLInProcessor,
      CastProcessor,
      LikeProcessor,
      CreateTableProcessor,
      TableReferenceProcessor,
      CreateSchemaProcessor,
      RenameTableProcessor,
      IndexReferenceProcessor,
      DropIndexProcessor,
      RenameIndexProcessor,
      ImmutableTimestampFunctionsProcessor,
    ));

export const defaultProcessorsRegistry: SQLProcessorsRegistry = {
  get register() {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    return globalDefaultProcessorsRegistry().register;
  },
  get: (tokenType) => globalDefaultProcessorsRegistry().get(tokenType),
  all: () => globalDefaultProcessorsRegistry().all(),
};
