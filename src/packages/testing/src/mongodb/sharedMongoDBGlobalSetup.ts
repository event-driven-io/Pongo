import { MongoDBContainer } from '@testcontainers/mongodb';
import type { TestProject } from 'vitest/node';
import { acquireContainer, releaseContainer } from '../sharedContainer';

export const setup = async (project: TestProject): Promise<void> => {
  const container = await acquireContainer('mongodb', () =>
    new MongoDBContainer('mongo:8.3.18').start(),
  );

  project.provide(
    'sharedMongoDBConnectionString',
    container.getConnectionString(),
  );
};

export const teardown = (): Promise<void> => releaseContainer('mongodb');
