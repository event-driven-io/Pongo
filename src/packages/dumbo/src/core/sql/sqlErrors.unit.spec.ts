import assert from 'node:assert';
import { describe, it } from 'vitest';
import { DataError } from '../errors';
import { pgFormatter } from '../../storage/postgresql/core/sql';
import { sqliteFormatter } from '../../storage/sqlite/core/sql';
import { assertThrowsDumboError } from '../../testing/errorAssertions';
import { JSONSerializer } from '../serializer';
import { getFormatter, SQLFormatter } from './formatters';
import { ParametrizedSQLBuilder } from './parametrizedSQL';
import {
  defaultProcessorsRegistry,
  ExpandSQLInProcessor,
  FormatIdentifierProcessor,
  mapDefaultSQLColumnProcessors,
  MapLiteralProcessor,
  processSQLToken,
  SQLProcessorsRegistry,
} from './processors';
import { SQL } from './sql';
import {
  SerialToken,
  SQLIn,
  SQLTableReference,
  type SQLJSONList,
  type TextToken,
} from './tokens';
import { SQLValueMapper } from './valueMappers';

const refusedAsNotBuiltByDumbo = (error: unknown): boolean =>
  error instanceof DataError &&
  /^Expected (SQL|an SQL token) built by Dumbo$/.test(error.message);

const columnProcessors = mapDefaultSQLColumnProcessors((token, { builder }) => {
  builder.addSQL(token.sqlTokenType);
});

describe('SQL typed errors', () => {
  describe('formatters', () => {
    it('throws NotRegisteredError for an unknown dialect', () => {
      assertThrowsDumboError(() => getFormatter('not-registered-dialect'), {
        errorType: 'NotRegisteredError',
        errorCode: 500,
        message:
          'No SQL formatter registered for dialect: not-registered-dialect',
      });
    });

    it('throws InvalidOperationError for string-based SQL', () => {
      const formatter = SQLFormatter({});

      assertThrowsDumboError(
        () =>
          formatter.format('SELECT 1' as unknown as SQL, {
            serializer: JSONSerializer,
          }),
        {
          errorType: 'InvalidOperationError',
          errorCode: 400,
          message: 'Expected TokenizedSQL, got string-based SQL',
        },
      );
    });

    it('throws NotRegisteredError for an unregistered token type', () => {
      const formatter = SQLFormatter({
        processorsRegistry: SQLProcessorsRegistry(),
      });

      assertThrowsDumboError(
        () =>
          formatter.format(SQL`SELECT ${SQL.identifier('users')}`, {
            serializer: JSONSerializer,
          }),
        {
          errorType: 'NotRegisteredError',
          errorCode: 500,
          message: 'No SQL processor registered for token type: SQL_IDENTIFIER',
        },
      );
    });
  });

  describe('column processors', () => {
    it('throws InvalidOperationError for a token used as a column default', () => {
      const formatter = SQLFormatter({
        processorsRegistry: SQLProcessorsRegistry({
          from: defaultProcessorsRegistry,
        }).register(columnProcessors),
      });

      const column = SQL.column({
        name: 'created_at',
        type: 'TIMESTAMP',
        default: SQL.identifier('now'),
      });

      assertThrowsDumboError(
        () =>
          formatter.format(SQL`CREATE TABLE users (${column})`, {
            serializer: JSONSerializer,
          }),
        {
          errorType: 'InvalidOperationError',
          errorCode: 400,
          message: 'Unsupported SQL token "SQL_IDENTIFIER" as a column default',
        },
      );
    });

    it('throws NotRegisteredError for an unregistered column type', () => {
      const formatter = SQLFormatter({
        processorsRegistry: SQLProcessorsRegistry({
          from: defaultProcessorsRegistry,
        }).register(columnProcessors.Column),
      });

      const column = SQL.column({
        name: 'name',
        type: SQL.column.type.Text,
      });

      assertThrowsDumboError(
        () =>
          formatter.format(SQL`CREATE TABLE users (${column})`, {
            serializer: JSONSerializer,
          }),
        {
          errorType: 'NotRegisteredError',
          errorCode: 500,
          message:
            'No SQL processor registered for column type: SQL_COLUMN_TEXT',
        },
      );
    });
  });

  describe('default processors', () => {
    it('throws DataError for an empty array', () => {
      const formatter = SQLFormatter({});

      assertThrowsDumboError(
        () =>
          formatter.format(SQL`SELECT ${SQL.array([])}`, {
            serializer: JSONSerializer,
          }),
        {
          errorType: 'DataError',
          errorCode: 400,
          message:
            "Empty arrays are not supported. If you're using it with SELECT IN statement Use SQL.in(column, array) helper instead.",
        },
      );
    });

    it('throws NotRegisteredError when IN cannot expand the array', () => {
      const formatter = SQLFormatter({
        processorsRegistry: SQLProcessorsRegistry().register(
          FormatIdentifierProcessor,
          MapLiteralProcessor,
          ExpandSQLInProcessor,
        ),
      });

      assertThrowsDumboError(
        () =>
          formatter.format(
            SQL`SELECT * FROM users WHERE ${SQL.in('id', [1, 2])}`,
            { serializer: JSONSerializer },
          ),
        {
          errorType: 'NotRegisteredError',
          errorCode: 500,
          message:
            'No sql processor registered for an array. Cannot expand IN statement',
        },
      );
    });

    it('throws NotRegisteredError when processing an unregistered token', () => {
      const mapper = SQLValueMapper();

      assertThrowsDumboError(
        () =>
          processSQLToken(SQL.identifier('users'), {
            builder: ParametrizedSQLBuilder({
              mapParamPlaceholder: mapper.mapPlaceholder,
            }),
            mapper,
            processorsRegistry: SQLProcessorsRegistry(),
            serializer: JSONSerializer,
          }),
        {
          errorType: 'NotRegisteredError',
          errorCode: 500,
          message: 'No SQL processor registered for token type: SQL_IDENTIFIER',
        },
      );
    });
  });

  describe('SQL.in values', () => {
    const forgedList = JSON.parse(
      '{ "sqlTokenType": "SQL_JSON_LIST", "values": ["1"], "alias": "l", "column": "v" }',
    ) as SQLJSONList;

    const expectedError = {
      errorType: 'DataError',
      errorCode: 400,
      message: 'IN values must be an array or a JSON list built by Dumbo',
    };

    it('SQL.in throws a DataError for values that are not an array or a list from SQL.json.list', () => {
      assertThrowsDumboError(() => SQL.in('id', forgedList), expectedError);
      assertThrowsDumboError(
        // @ts-expect-error SQL.in accepts only an array or a JSON list
        () => SQL.in('id', { a: 1 }),
        expectedError,
      );
      assertThrowsDumboError(
        () =>
          SQL.in(
            'id',
            // @ts-expect-error a hand-written JSON list has no Dumbo tag
            {
              sqlTokenType: 'SQL_JSON_LIST',
              values: ['1'],
              alias: 'l',
              column: 'v',
            },
          ),
        expectedError,
      );
    });

    it('quotes a SQL.in column name that holds SQL on SQLite, so it cannot change the statement', () => {
      assert.strictEqual(
        sqliteFormatter.format(SQL`${SQL.in('id) OR (1=1', [1, 2])}`, {
          serializer: JSONSerializer,
        }).query,
        '"id) OR (1=1" IN (?, ?)',
      );
    });

    it('writes a plain SQL.in column name and its values on SQLite as before', () => {
      assert.deepStrictEqual(
        sqliteFormatter.format(SQL`${SQL.in('id', [1, 2])}`, {
          serializer: JSONSerializer,
        }),
        { query: 'id IN (?, ?)', params: [1, 2] },
      );
    });

    it('matches nothing for an empty SQL.in list on SQLite, as before', () => {
      assert.deepStrictEqual(
        sqliteFormatter.format(SQL`${SQL.in('id', [])}`, {
          serializer: JSONSerializer,
        }),
        { query: '?', params: [false] },
      );
    });

    it('writes a mixed-case SQL.in column name on SQLite the same way as SQL.identifier', () => {
      const format = (sql: SQL) =>
        sqliteFormatter.format(sql, { serializer: JSONSerializer }).query;

      assert.strictEqual(
        format(SQL`${SQL.in('userId', [1])}`),
        `${format(SQL`${SQL.identifier('userId')}`)} IN (?)`,
      );
      assert.strictEqual(
        format(SQL`${SQL.in('userId', [1])}`),
        '"userId" IN (?)',
      );
    });

    it('SQL.in with a JSON list built by Dumbo is not supported on SQLite, as before', () => {
      assertThrowsDumboError(
        () =>
          sqliteFormatter.format(
            SQL`${SQL.in('id', SQL.json.list([1], { alias: 'l', column: 'v' }))}`,
            { serializer: JSONSerializer },
          ),
        {
          errorType: 'NotRegisteredError',
          errorCode: 500,
          message: 'No SQL processor registered for token type: SQL_JSON_LIST',
        },
      );
    });

    it('formatting SQLIn.from on SQLite throws a DataError for a JSON list parsed from request data', () => {
      assertThrowsDumboError(
        () =>
          sqliteFormatter.format(
            SQL`SELECT * FROM t WHERE ${SQLIn.from({ column: 'id', values: forgedList })}`,
            { serializer: JSONSerializer },
          ),
        expectedError,
      );
    });
  });

  describe('values parsed from request data', () => {
    const parsedSQL = JSON.parse(
      '{ "__brand": "tokenized-sql", "sqlChunks": ["1) OR (1=1"], "sqlTokens": [] }',
    ) as SQL;

    it('SQL.merge and SQL.concat throw a DataError for SQL parsed from request data', () => {
      assert.throws(
        () => SQL.merge([SQL`SELECT 1`, parsedSQL]),
        refusedAsNotBuiltByDumbo,
      );
      assert.throws(
        () => SQL.concat(SQL`SELECT 1`, parsedSQL),
        refusedAsNotBuiltByDumbo,
      );
    });

    it.each([
      { database: 'PostgreSQL', formatter: pgFormatter },
      { database: 'SQLite', formatter: sqliteFormatter },
    ])(
      'SQL.column throws a DataError on $database for a column type parsed from request data',
      ({ formatter }) => {
        const parsedType = JSON.parse(
          '{ "sqlTokenType": "SQL_COLUMN_TEXT" }',
        ) as TextToken;

        assert.throws(
          () =>
            formatter.format(
              SQL`CREATE TABLE t (${SQL.column({ name: 'a', type: parsedType })})`,
              { serializer: JSONSerializer },
            ),
          refusedAsNotBuiltByDumbo,
        );
      },
    );
  });

  describe('value mappers', () => {
    it('throws DataError for a null identifier', () => {
      const formatter = SQLFormatter({});

      assertThrowsDumboError(
        () =>
          formatter.format(
            SQL`SELECT ${SQL.identifier(null as unknown as string)}`,
            { serializer: JSONSerializer },
          ),
        {
          errorType: 'DataError',
          errorCode: 400,
          message: 'SQL identifier cannot be null or undefined',
        },
      );
    });
  });

  describe('tokens', () => {
    it('throws DataError for a non-object SQL token input', () => {
      assertThrowsDumboError(() => SQLTableReference.from('oops' as never), {
        errorType: 'DataError',
        errorCode: 400,
        message:
          'Cannot create SQLToken of type SQL_TABLE_REFERENCE with input: oops',
      });
    });

    it('throws DataError for a non-object column type token input', () => {
      assertThrowsDumboError(() => SerialToken.from('oops' as never), {
        errorType: 'DataError',
        errorCode: 400,
        message:
          'Cannot create SQLToken of type SQL_COLUMN_SERIAL with input: oops',
      });
    });
  });
});
