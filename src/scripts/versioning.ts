import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

export type SourceVersion = { file: string; before: string; after: string };

export type VersionLine = { manifests: string[]; sources?: SourceVersion[] };

export type VersionConfig = {
  lines: Record<string, VersionLine>;
  pinnedIn?: string[];
};

export type Versions = Record<string, string | undefined>;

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

export const withSourceVersion = (
  source: string,
  { before, after }: Omit<SourceVersion, 'file'>,
  version: string,
) => {
  const sourceVersion = new RegExp(
    `(${escapeRegExp(before)}).*?(${escapeRegExp(after)})`,
  );

  if (!sourceVersion.test(source))
    throw new Error(`No version found after "${before}" in the source`);

  return source.replace(sourceVersion, `$1${version}$2`);
};

export const setVersions = (
  rootDirectory: string,
  config: VersionConfig,
  versions: Versions,
) => {
  const read = (file: string) =>
    readFileSync(join(rootDirectory, file), 'utf8');
  const write = (file: string, content: string) =>
    writeFileSync(join(rootDirectory, file), content);

  const pinFiles = [
    ...Object.values(config.lines).flatMap((line) => line.manifests),
    ...(config.pinnedIn ?? []),
  ];

  for (const [lineName, line] of Object.entries(config.lines)) {
    const version = versions[lineName];
    if (version === undefined) continue;

    const packageNames = line.manifests.map(
      (file) => (JSON.parse(read(file)) as { name: string }).name,
    );

    for (const file of line.manifests)
      write(file, withPackageVersion(read(file), version));

    for (const file of pinFiles)
      write(file, withPinnedVersions(read(file), packageNames, version));

    for (const source of line.sources ?? [])
      write(source.file, withSourceVersion(read(source.file), source, version));
  }
};

export const parseVersions = (args: string[], lineNames: string[]) => {
  const { values } = parseArgs({
    args,
    options: Object.fromEntries(
      lineNames.map((lineName) => [lineName, { type: 'string' as const }]),
    ),
  });
  const versions = values;

  if (Object.values(versions).every((version) => version === undefined))
    throw new Error(
      `Usage: npm run version:set -- ${lineNames.map((lineName) => `--${lineName} <version>`).join(' ')}`,
    );

  for (const version of Object.values(versions))
    if (version !== undefined && !isVersion(version))
      throw new Error(`"${version}" is not a version`);

  return versions;
};

export const runSetVersion = (
  rootDirectory: string,
  config: VersionConfig,
  args: string[],
) => {
  setVersions(
    rootDirectory,
    config,
    parseVersions(args, Object.keys(config.lines)),
  );

  const install = spawnSync(
    'npm',
    ['install', '--package-lock-only', '--ignore-scripts'],
    { cwd: rootDirectory, stdio: 'inherit' },
  );
  process.exitCode = install.status ?? 1;
};
