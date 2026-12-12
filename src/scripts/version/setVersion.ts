import { resolve } from 'node:path';
import { runSetVersion, type VersionLines } from './versioning.ts';

export const rootDirectory = resolve(import.meta.dirname, '../..');

export const versionLines = {
  pongo: {
    manifests: [
      'package.json',
      'packages/pongo/package.json',
      'packages/pongo-shims/package.json',
    ],
    sources: [
      {
        file: 'packages/pongo/src/commandLine/shell.ts',
        before: 'Starting Pongo Shell (version: ',
        after: ')',
      },
    ],
  },
  dumbo: {
    manifests: ['packages/dumbo/package.json'],
  },
} satisfies VersionLines;

if (import.meta.main)
  runSetVersion(rootDirectory, versionLines, process.argv.slice(2));
