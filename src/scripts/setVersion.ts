import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const isVersion = (text: string) =>
  /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/.test(text);

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const withPackageVersion = (manifest: string, version: string) => {
  const versionField = /("version":\s*")[^"]*(")/;

  if (!versionField.test(manifest))
    throw new Error('No "version" field found in the manifest');

  return manifest.replace(versionField, `$1${version}$2`);
};

export const withPinnedVersions = (
  manifest: string,
  packageNames: string[],
  version: string,
) =>
  packageNames.reduce(
    (content, name) =>
      content.replace(
        new RegExp(`("${escapeRegExp(name)}":\\s*")[^"]*(")`, 'g'),
        `$1${version}$2`,
      ),
    manifest,
  );

export const withShellVersion = (source: string, version: string) => {
  const shellVersion = /(Starting Pongo Shell \(version: )[^)]*(\))/;

  if (!shellVersion.test(source))
    throw new Error('No Pongo Shell version found');

  return source.replace(shellVersion, `$1${version}$2`);
};

export const versionedFiles = () => ({
  pongo: {
    manifests: [
      'package.json',
      'packages/pongo/package.json',
      'packages/pongo-shims/package.json',
    ],
    packageNames: ['@event-driven-io/pongo', '@event-driven-io/pongo-shims'],
  },
  dumbo: {
    manifests: ['packages/dumbo/package.json'],
    packageNames: ['@event-driven-io/dumbo'],
  },
  shell: 'packages/pongo/src/commandLine/shell.ts',
});

export type Versions = { pongo?: string; dumbo?: string };

export const setVersion = (rootDirectory: string, versions: Versions) => {
  for (const version of Object.values(versions))
    if (version !== undefined && !isVersion(version))
      throw new Error(`"${version}" is not a version`);

  const files = versionedFiles();
  const read = (file: string) =>
    readFileSync(join(rootDirectory, file), 'utf8');
  const write = (file: string, content: string) =>
    writeFileSync(join(rootDirectory, file), content);
  const allManifests = [...files.pongo.manifests, ...files.dumbo.manifests];

  for (const line of ['pongo', 'dumbo'] as const) {
    const version = versions[line];
    if (version === undefined) continue;

    for (const file of files[line].manifests)
      write(file, withPackageVersion(read(file), version));

    for (const file of allManifests)
      write(
        file,
        withPinnedVersions(read(file), files[line].packageNames, version),
      );
  }

  if (versions.pongo !== undefined)
    write(files.shell, withShellVersion(read(files.shell), versions.pongo));
};

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const { values } = parseArgs({
    options: { pongo: { type: 'string' }, dumbo: { type: 'string' } },
  });

  if (values.pongo === undefined && values.dumbo === undefined)
    throw new Error(
      'Usage: npm run version:set -- --pongo <version> --dumbo <version>',
    );

  const rootDirectory = resolve(import.meta.dirname, '..');

  setVersion(rootDirectory, values);

  const install = spawnSync(
    'npm',
    ['install', '--package-lock-only', '--ignore-scripts'],
    { cwd: rootDirectory, stdio: 'inherit' },
  );
  process.exitCode = install.status ?? 1;
}
