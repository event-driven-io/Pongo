import { dumbo, dumboSchema, SQL, sqlMigration } from '@event-driven-io/dumbo';
import {
  sharedPostgreSQLDatabase,
  type SharedPostgreSQLDatabase,
} from '@event-driven-io/testing/postgresql';
import assert from 'assert';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { pongoDriver } from '..';
import {
  pongoClient,
  pongoSchema,
  type PongoCollectionComponent,
  type PongoDbSchema,
} from '../../../../core';

type User = { email: string };

describe('Changing an index', () => {
  let database: SharedPostgreSQLDatabase;
  let connectionString: string;
  let pool: ReturnType<typeof dumbo>;

  beforeAll(async () => {
    database = await sharedPostgreSQLDatabase();
    connectionString = database.connectionString;
    pool = dumbo({ connectionString });
  });

  afterAll(async () => {
    await pool.close();
    await database.close();
  });

  beforeEach(async () => {
    await pool.execute.command(
      SQL`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`,
    );
  });

  const migrate = async (shop: PongoDbSchema) => {
    const client = pongoClient({
      driver: pongoDriver,
      connectionString,
      schema: { definition: pongoSchema.client({ shop }) },
    });
    try {
      await client.db('shop').schema.migrate();
    } finally {
      await client.close();
    }
  };
  const shopWith = (users: PongoCollectionComponent<User>) =>
    pongoSchema.db({ collections: { users } });
  const userIndexes = async () =>
    (
      await pool.execute.query<{ indexname: string; indexdef: string }>(
        SQL`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'users' AND indexname <> 'users_pkey' ORDER BY indexname`,
      )
    ).rows;

  it('refuses a changed index declared under the same name', async () => {
    await migrate(
      shopWith(
        pongoSchema.collection<User>('users', {
          indexes: { email: pongoSchema.index('users_email_idx', 'email') },
        }),
      ),
    );

    await assert.rejects(
      migrate(
        shopWith(
          pongoSchema.collection<User>('users', {
            indexes: {
              email: pongoSchema.index.unique('users_email_idx', 'email'),
            },
          }),
        ),
      ),
      /Migration hash mismatch for "index:pongo_index:users:users_email_idx:create"/,
    );
  });

  it('drops the index and creates it again when it drops if exists', async () => {
    await migrate(
      shopWith(
        pongoSchema.collection<User>('users', {
          indexes: {
            email: pongoSchema.index('users_email_idx', 'email', {
              dropIfExists: true,
            }),
          },
        }),
      ),
    );

    // #region drop-if-exists
    const users = pongoSchema.collection<User>('users', {
      indexes: {
        email: pongoSchema.index.unique('users_email_idx', 'email', {
          dropIfExists: true,
        }),
      },
    });
    // #endregion drop-if-exists
    await migrate(shopWith(users));

    const [index] = await userIndexes();
    assert.match(index!.indexdef, /CREATE UNIQUE INDEX users_email_idx/);
  });

  it('runs your own migrations after the collections and their indexes', async () => {
    await migrate(
      shopWith(
        pongoSchema.collection<User>('users', {
          indexes: { email: pongoSchema.index('users_email_idx', 'email') },
        }),
      ),
    );

    // #region own-migrations
    const shop = pongoSchema.db(
      {
        collections: {
          users: pongoSchema.collection<User>('users', {
            indexes: {
              email: pongoSchema.index.unique('users_email_uq', 'email'),
            },
          }),
        },
      },
      {
        app: dumboSchema.extension('app', {
          migrations: () => [
            sqlMigration('app:users:drop-users-email-idx', [
              SQL`DROP INDEX IF EXISTS users_email_idx`,
            ]),
          ],
        }),
      },
    );

    const client = pongoClient({
      driver: pongoDriver,
      connectionString,
      schema: { definition: pongoSchema.client({ shop }) },
    });

    await client.db('shop').schema.migrate();
    // #endregion own-migrations
    await client.close();

    assert.deepStrictEqual(
      shop.migrations().map(({ name }) => name),
      [
        'table:pongo_collection:users:create',
        'index:pongo_index:users:users_email_uq:create',
        'app:users:drop-users-email-idx',
      ],
    );
    assert.deepStrictEqual(
      (await userIndexes()).map(({ indexname }) => indexname),
      ['users_email_uq'],
    );
  });
});
