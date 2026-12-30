import assert from 'node:assert';
import { describe, it } from 'vitest';
import { InvalidOperationError } from '../../../errors';
import { JSONSerializer } from '../../../serializer';
import { SQL } from '../../../sql';
import { duckdbFormatter } from '../../../../storage/duckdb/sql/formatter';
import { pgFormatter } from '../../../../storage/postgresql/core/sql/formatter';
import { sqliteFormatter } from '../../../../storage/sqlite/core/sql/formatter';
import { dumboSchema } from '../../dumboSchema';
import type { AnySchemaComponent } from '../../schemaComponent';

const { column, database, schema, sequence, table } = dumboSchema;
const { BigInteger } = SQL.column.type;

const position = sequence('position', { startWith: 100, incrementBy: 10n });

const tableWithPosition = <const Name extends string>(name: Name) =>
  table(name, {
    sequences: { position },
    columns: {
      position: column('position', BigInteger, { default: position.nextValue }),
    },
  });

const formatters = [
  { database: 'PostgreSQL', formatter: pgFormatter },
  { database: 'DuckDB', formatter: duckdbFormatter },
];

const migrationNames = (component: AnySchemaComponent) =>
  component.migrations().map(({ name }) => name);

describe('sequence component', () => {
  it('creates the sequence before the table that uses it', () => {
    assert.deepStrictEqual(migrationNames(tableWithPosition('messages')), [
      'sequence:position:create',
      'table:messages:create',
    ]);
  });

  it('creates a sequence once when two tables share it', () => {
    assert.deepStrictEqual(
      migrationNames(
        database({
          tables: {
            messages: tableWithPosition('messages'),
            archive: tableWithPosition('archive'),
          },
        }),
      ),
      [
        'sequence:position:create',
        'table:messages:create',
        'table:archive:create',
      ],
    );
  });

  it.each(formatters)(
    'places the sequence and the column default in the schema of the table on $database',
    ({ formatter }) => {
      const sqls = schema(`it's`, { messages: tableWithPosition('messages') })
        .migrations()
        .flatMap(({ sqls }) => sqls)
        .slice(1)
        .map((sql) =>
          formatter
            .format(sql, { serializer: JSONSerializer })
            .query.replaceAll(/"(position|messages)"/g, '$1'),
        );

      assert.deepStrictEqual(sqls, [
        `CREATE SEQUENCE IF NOT EXISTS "it's".position START WITH 100 INCREMENT BY 10`,
        `CREATE TABLE IF NOT EXISTS "it's".messages (position BIGINT DEFAULT nextval('"it''s".position'))`,
      ]);
    },
  );

  it.each(formatters)(
    'reads the next value in a query on $database',
    ({ formatter }) => {
      const { query, params } = formatter.format(
        SQL`SELECT ${position.withDatabaseSchemaName('crm').nextValue} AS next`,
        { serializer: JSONSerializer },
      );

      assert.strictEqual(
        query.replaceAll('"', ''),
        `SELECT nextval('crm.position') AS next`,
      );
      assert.deepStrictEqual(params, []);
    },
  );

  it('refuses a start or a step that is not a whole number', () => {
    for (const options of [{ startWith: 1.5 }, { incrementBy: NaN }])
      assert.throws(() => sequence('wrong', options), {
        errorType: InvalidOperationError.ErrorType,
      });
  });

  it('refuses a name PostgreSQL would shorten, in the migration and in a query', () => {
    const long = sequence('s'.repeat(70));

    for (const sql of [
      ...long.migrations().flatMap(({ sqls }) => sqls),
      SQL`SELECT ${long.nextValue}`,
    ])
      assert.throws(() =>
        pgFormatter.format(sql, { serializer: JSONSerializer }),
      );
  });

  it('refuses sequences on SQLite and names the alternative', () => {
    for (const sql of [
      ...position.migrations().flatMap(({ sqls }) => sqls),
      SQL`SELECT ${position.nextValue}`,
    ])
      assert.throws(
        () => sqliteFormatter.format(sql, { serializer: JSONSerializer }),
        {
          errorType: InvalidOperationError.ErrorType,
          message: /SQLite has no sequences.*AutoIncrement/,
        },
      );
  });
});
