import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSetVersion, type VersionConfig } from './versioning.ts';

export const versionConfig = {
  lines: {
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
  },
} satisfies VersionConfig;

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  runSetVersion(
    resolve(import.meta.dirname, '..'),
    versionConfig,
    process.argv.slice(2),
  );
}
