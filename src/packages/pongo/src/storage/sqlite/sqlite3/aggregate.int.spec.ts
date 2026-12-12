import {
  SQLiteConnectionString,
  sqlite3Pool,
  tableExists,
} from '@event-driven-io/dumbo/sqlite3';
import { dumboSchema, SQL } from '@event-driven-io/dumbo';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  pongoClient,
  pongoSchema,
  type PongoClient,
  type PongoClientSchema,
  type PongoFilter,
} from '../../../core';
import { sqlite3Driver } from './';

type Document = { _id: string } & Record<string, unknown>;

describe('SQLite $lookup collections', () => {
  let fileName: string;
  let clients: PongoClient[];

  const openClient = (schema?: { definition: PongoClientSchema }) => {
    const client = pongoClient({
      driver: sqlite3Driver,
      connectionString: SQLiteConnectionString(`file:${fileName}`),
      ...(schema ? { schema } : {}),
    });
    clients.push(client);
    return client;
  };

  beforeEach(() => {
    fileName = path.resolve(
      '/tmp',
      `pongo-sqlite3-aggregate-${randomUUID()}.db`,
    );
    clients = [];
  });

  afterEach(async () => {
    for (const client of clients) await client.close();

    for (const suffix of ['', '-shm', '-wal']) {
      try {
        fs.unlinkSync(`${fileName}${suffix}`);
      } catch {
        // ignore missing files
      }
    }
  });

  it('joins documents of a collection this client has not opened', async () => {
    const writer = openClient().db();
    await writer
      .collection<Document>('customers')
      .insertOne({ _id: 'c1', name: 'Anna' });
    await writer
      .collection<Document>('orders')
      .insertOne({ _id: 'o1', customerId: 'c1' });

    const results = await openClient()
      .db()
      .collection<Document>('customers')
      .aggregate([
        {
          $lookup: {
            from: 'orders',
            localField: '_id',
            foreignField: 'customerId',
            as: 'orders',
          },
        },
      ]);

    assert.deepStrictEqual(results, [
      {
        _id: 'c1',
        name: 'Anna',
        _version: 1n,
        orders: [{ _id: 'o1', customerId: 'c1', _version: 1n }],
      },
    ]);
  });

  it('does not create a collection that does not exist', async () => {
    await openClient()
      .db()
      .collection<Document>('customers')
      .aggregate([
        {
          $lookup: {
            from: 'not_created',
            localField: '_id',
            foreignField: 'customerId',
            as: 'orders',
          },
        },
      ]);

    const pool = sqlite3Pool({ fileName });
    try {
      assert.equal(await tableExists(pool.execute, 'not_created'), false);
    } finally {
      await pool.close();
    }
  });

  it('joins by _version the way filters read it', async () => {
    const db = openClient().db();
    const orders = db.collection<Document>('versioned_orders');
    await orders.insertMany([{ _id: 'o1' }, { _id: 'o2' }]);
    await orders.updateOne({ _id: 'o2' }, { $set: { status: 'paid' } });
    const probes = db.collection<Document>('version_probes');
    await probes.insertOne({ _id: 'p1', wanted: 2 });

    const byForeignVersion = await probes.aggregate<{ orders: Document[] }>([
      {
        $lookup: {
          from: 'versioned_orders',
          localField: 'wanted',
          foreignField: '_version',
          as: 'orders',
        },
      },
    ]);
    const byLocalVersion = await orders.aggregate<{ probes: Document[] }>([
      { $sort: { _id: 1 } },
      {
        $lookup: {
          from: 'version_probes',
          localField: '_version',
          foreignField: 'wanted',
          as: 'probes',
        },
      },
    ]);

    assert.deepStrictEqual(
      byForeignVersion.map(({ orders }) => orders.map(({ _id }) => _id)),
      [['o2']],
    );
    assert.deepStrictEqual(
      byLocalVersion.map(({ _id, probes }) => [
        _id,
        probes.map(({ _id }) => _id),
      ]),
      [
        ['o1', []],
        ['o2', ['p1']],
      ],
    );
  });

  it('rejects a lookup from a table that is not a Pongo collection', async () => {
    const legacy = dumboSchema.extension('legacy', {
      tables: {
        lookup_messages: dumboSchema.table('lookup_messages', {
          columns: {
            id: dumboSchema.column('id', SQL.column.type.Text, {
              primaryKey: true,
            }),
          },
        }),
      },
    });
    const db = openClient({
      definition: pongoSchema.client({
        main: pongoSchema.db('main', { schemas: {} }, { legacy }),
      }),
    }).db();

    await assert.rejects(
      db.collection<Document>('lookup_customers').aggregate([
        {
          $lookup: {
            from: 'lookup_messages',
            localField: '_id',
            foreignField: 'id',
            as: 'messages',
          },
        },
      ]),
      {
        errorType: 'PongoError',
        message:
          'Table "lookup_messages" in the default database schema is not a Pongo collection',
      },
    );
  });

  it('remembers a lookup collection found in the database instead of checking it again', async () => {
    const writer = openClient().db();
    await writer
      .collection<Document>('remembered_orders')
      .insertOne({ _id: 'o1', customerId: 'c1' });
    const customers = openClient()
      .db()
      .collection<Document>('remembered_customers');
    await customers.insertOne({ _id: 'c1' });
    const pipeline = [
      {
        $lookup: {
          from: 'remembered_orders',
          localField: '_id',
          foreignField: 'customerId',
          as: 'orders',
        },
      },
    ];
    await customers.aggregate(pipeline);

    await writer.collection<Document>('remembered_orders').drop();

    await assert.rejects(customers.aggregate(pipeline));
  });

  it('matches a joined _version the way find matches _version', async () => {
    const db = openClient().db();
    const orders = db.collection<Document>('numbered_orders');
    await orders.insertMany([
      { _id: 'o1', customerId: 'c1' },
      { _id: 'o2', customerId: 'c2' },
    ]);
    for (let update = 0; update < 9; update++)
      await orders.updateOne({ _id: 'o1' }, { $inc: { updates: 1 } });
    for (let update = 0; update < 8; update++)
      await orders.updateOne({ _id: 'o2' }, { $inc: { updates: 1 } });
    const customers = db.collection<Document>('numbered_customers');
    await customers.insertMany([{ _id: 'c1' }, { _id: 'c2' }]);
    const ordersOf = {
      $lookup: {
        from: 'numbered_orders',
        localField: '_id',
        foreignField: 'customerId',
        as: 'orders',
      },
    };
    const conditions: [string, unknown][] = [
      ['9', 9],
      ['9n', 9n],
      ["'9'", '9'],
      ['$gt 9n', { $gt: 9n }],
      ["$gt '9'", { $gt: '9' }],
      ['$lte 9n', { $lte: 9n }],
      ["$ne '9'", { $ne: '9' }],
      ['$in 9n, 11n', { $in: [9n, 11n] }],
      ["$nin '9'", { $nin: ['9'] }],
    ];

    for (const [name, condition] of conditions) {
      const found = await orders.find(
        { _version: condition },
        { sort: { _id: 1 } },
      );
      const matched = await customers.aggregate([
        ordersOf,
        { $match: { 'orders._version': condition } },
        { $sort: { _id: 1 } },
      ]);

      assert.deepStrictEqual(
        matched.map(({ _id }) => _id),
        found.map(({ customerId }) => customerId),
        name,
      );
    }
  });

  it('matches a joined _version given as a bigint or text in any filter form', async () => {
    const db = openClient().db();
    const orders = db.collection<Document>('filtered_orders');
    await orders.insertMany([
      { _id: 'o1', customerId: 'c1' },
      { _id: 'o2', customerId: 'c2' },
    ]);
    await orders.updateOne({ _id: 'o1' }, { $inc: { updates: 1 } });
    const customers = db.collection<Document>('filtered_customers');
    await customers.insertMany([{ _id: 'c1' }, { _id: 'c2' }]);
    const ordersOf = {
      $lookup: {
        from: 'filtered_orders',
        localField: '_id',
        foreignField: 'customerId',
        as: 'orders',
      },
    };
    const filters: [string, PongoFilter<Document>][] = [
      ['$or', { $or: [{ 'orders._version': 2n }] }],
      ['$and', { $and: [{ 'orders._version': '2' }] }],
      ['$nor', { $nor: [{ 'orders._version': 1n }] }],
      ['$elemMatch', { orders: { $elemMatch: { _version: 2n } } }],
    ];

    for (const [name, filter] of filters) {
      const matched = await customers.aggregate([ordersOf, { $match: filter }]);

      assert.deepStrictEqual(
        matched.map(({ _id }) => _id),
        ['c1'],
        name,
      );
    }
  });

  it('sorts by a joined _version as a number', async () => {
    const db = openClient().db();
    const orders = db.collection<Document>('sorted_orders');
    await orders.insertMany([
      { _id: 'o1', customerId: 'c1' },
      { _id: 'o2', customerId: 'c2' },
    ]);
    for (let update = 0; update < 9; update++)
      await orders.updateOne({ _id: 'o1' }, { $inc: { updates: 1 } });
    for (let update = 0; update < 8; update++)
      await orders.updateOne({ _id: 'o2' }, { $inc: { updates: 1 } });
    const customers = db.collection<Document>('sorted_customers');
    await customers.insertMany([{ _id: 'c1' }, { _id: 'c2' }]);

    const sorted = await customers.aggregate([
      {
        $lookup: {
          from: 'sorted_orders',
          localField: '_id',
          foreignField: 'customerId',
          as: 'orders',
        },
      },
      { $sort: { 'orders._version': -1 } },
    ]);

    assert.deepStrictEqual(
      sorted.map(({ _id }) => _id),
      ['c1', 'c2'],
    );
  });
});
