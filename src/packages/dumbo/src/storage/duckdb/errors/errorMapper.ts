import {
  CheckViolationError,
  ConnectionError,
  DataError,
  DumboError,
  ForeignKeyViolationError,
  InsufficientResourcesError,
  IntegrityConstraintViolationError,
  InvalidOperationError,
  LockNotAvailableError,
  NotNullViolationError,
  QueryCanceledError,
  SerializationError,
  SystemError,
  UniqueConstraintError,
} from '../../../core';

type MappedError = { message: string; cause: Error | undefined };

const withoutQuotedValues = (message: string): string =>
  message.replace(/"[^"]*"/g, '""');

const parseDuckDBMessage = (message: string) => {
  const { type, detail } =
    /^(?:(?<type>[A-Za-z ]+) Error: )?(?:Failed to (?:commit|append): )?(?<detail>.*)/s.exec(
      withoutQuotedValues(message),
    )?.groups ?? {};
  return { type, detail: detail ?? '' };
};

const mapConstraintError = (
  detail: string,
  error: MappedError,
): DumboError | undefined => {
  if (
    /^(Duplicate key|PRIMARY KEY or UNIQUE constraint violation|Data contains duplicates)/.test(
      detail,
    )
  )
    return new UniqueConstraintError(error);

  if (detail.startsWith('Violates foreign key constraint'))
    return new ForeignKeyViolationError(error);

  if (detail.startsWith('NOT NULL constraint failed'))
    return new NotNullViolationError(error);

  if (detail.startsWith('CHECK constraint failed'))
    return new CheckViolationError(error);

  return undefined;
};

const mapTransactionError = (
  detail: string,
  error: MappedError,
): DumboError | undefined => {
  if (
    /conflict|(another|different|concurrent) transaction|after the transaction started|dependency, subject .* has been deleted/i.test(
      detail,
    )
  )
    return new SerializationError(error);

  if (
    /transaction is aborted|within a transaction|no transaction is active|read-only mode/.test(
      detail,
    )
  )
    return new InvalidOperationError(error);

  return undefined;
};

const mapHTTPError = (detail: string, error: MappedError): DumboError =>
  /' \(HTTP 4\d\d /.test(detail)
    ? new InvalidOperationError(error)
    : new ConnectionError(error);

const mapIOError = (detail: string, error: MappedError): DumboError => {
  if (/ error for HTTP [A-Z]+ to '/.test(detail))
    return new ConnectionError(error);

  if (detail.startsWith('Could not set lock'))
    return new LockNotAvailableError(error);

  if (error.message.includes('No space left on device'))
    return new InsufficientResourcesError(error);

  if (
    /No such file or directory|No files found|not found|does not exist|not a valid DuckDB database|Is a directory|Permission denied/.test(
      detail,
    )
  )
    return new InvalidOperationError(error);

  return new SystemError(error);
};

export const isAbortedTransactionError = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.includes('Current transaction is aborted');

export const mapDuckDBError = (error: unknown): DumboError => {
  if (DumboError.isInstanceOf<DumboError>(error)) return error;

  const mapped: MappedError = {
    message: error instanceof Error ? error.message : String(error),
    cause: error instanceof Error ? error : undefined,
  };
  const { type, detail } = parseDuckDBMessage(mapped.message);
  const unknownError = () => new DumboError({ status: 500, ...mapped });

  switch (type) {
    case undefined:
      return mapConstraintError(detail, mapped) ?? unknownError();

    case 'Constraint':
      return (
        mapConstraintError(detail, mapped) ??
        new IntegrityConstraintViolationError(mapped)
      );

    case 'TransactionContext':
      return (
        mapConstraintError(detail, mapped) ??
        mapTransactionError(detail, mapped) ??
        unknownError()
      );

    case 'IO':
      return mapIOError(detail, mapped);

    case 'HTTP':
      return mapHTTPError(detail, mapped);

    case 'Resource In Use':
      return new LockNotAvailableError(mapped);

    case 'Out of Memory':
      return new InsufficientResourcesError(mapped);

    case 'INTERRUPT':
      return new QueryCanceledError(mapped);

    case 'Invalid Input':
      return detail.endsWith('read-only mode!')
        ? new InvalidOperationError(mapped)
        : new DataError(mapped);

    case 'Conversion':
    case 'Decimal':
    case 'Divide by Zero':
    case 'Invalid type':
    case 'Mismatch Type':
    case 'Object Size':
    case 'Out of Range':
    case 'Sequence':
      return new DataError(mapped);

    case 'Binder':
    case 'Catalog':
    case 'Connection':
    case 'Dependency':
    case 'Extension Autoloading':
    case 'File Not Found':
    case 'Invalid Configuration':
    case 'Missing Extension':
    case 'Not implemented':
    case 'Parameter Not Allowed':
    case 'Parameter Not Resolved':
    case 'Parser':
    case 'Permission':
    case 'Settings':
    case 'Syntax':
      return new InvalidOperationError(mapped);

    default:
      return unknownError();
  }
};
