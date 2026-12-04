import { createBoundedConnectionPool } from '@event-driven-io/dumbo';
import { pongoCache, pongoClient, pongoSchema } from '@event-driven-io/pongo';
import { pongoDriver } from '@event-driven-io/pongo/cloudflare';
import { MongoClient } from '@event-driven-io/pongo/shim';

const users = pongoSchema.collection('users');
const schema = pongoSchema.client({
  browser: pongoSchema.db('browser', { collections: { users } }),
});
const options = {
  driver: pongoDriver,
  database: {},
  schema: { definition: schema, autoMigration: 'None' },
};
const client = pongoClient(options);
const shim = new MongoClient(options);
const cache = pongoCache({ type: 'in-memory', max: 2 });
cache.set('users:1', { _id: '1', name: 'Ada' });

window.pongoBrowser = {
  collectionName: client.db('browser').collection('users').collectionName,
  shimCollectionName: shim.db('browser').collection('users').collectionName,
  cachedDocument: await cache.get('users:1'),
  processType: typeof process,
  bufferType: typeof Buffer,
  requireType: typeof require,
};

window.runQueuedPoolWork = async () => {
  // Given
  const pool = createBoundedConnectionPool({
    driverType: 'browser-test',
    maxConnections: 1,
    getConnection: () => ({ close: () => Promise.resolve() }),
  });
  const connectionHeld = Promise.withResolvers();
  const releaseConnection = Promise.withResolvers();
  const callStartOrder = [];

  try {
    const holdingCall = pool.withConnection(async () => {
      callStartOrder.push('holding call');
      connectionHeld.resolve();
      await releaseConnection.promise;
      return 'holding call result';
    });
    await connectionHeld.promise;

    const firstWaitingCall = pool.withConnection(async () => {
      callStartOrder.push('first waiting call');
      await Promise.resolve();
      return 'first waiting call result';
    });
    const secondWaitingCall = pool.withConnection(() => {
      callStartOrder.push('second waiting call');
      return Promise.resolve('second waiting call result');
    });
    const callsStartedWhileConnectionHeld = [...callStartOrder];

    // When
    releaseConnection.resolve();
    const callResults = await Promise.all([
      holdingCall,
      firstWaitingCall,
      secondWaitingCall,
    ]);

    return {
      callsStartedWhileConnectionHeld,
      callStartOrder,
      callResults,
      processType: typeof process,
    };
  } finally {
    releaseConnection.resolve();
    await pool.close();
  }
};
