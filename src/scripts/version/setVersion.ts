import { resolve } from 'node:path';
import { runSetVersion, type VersionConfig } from './versioning.ts';

export const rootDirectory = resolve(import.meta.dirname, '../..');

export const versionConfig = {
  lines: {
    pongo: {
      sources: [
        {
          file: 'packages/pongo/src/commandLine/shell.ts',
          before: 'Starting Pongo Shell (version: ',
          after: ')',
        },
      ],
    },
    dumbo: { packages: ['@event-driven-io/dumbo'] },
  },
  excluded: ['@event-driven-io/testing'],
} satisfies VersionConfig;

if (import.meta.main)
  runSetVersion(rootDirectory, versionConfig, process.argv.slice(2));
