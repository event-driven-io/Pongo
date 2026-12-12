import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

type VersionPlace = { file: string; before: string; after: string };

export type VersionLines = Record<
  string,
  { manifests: string[]; pinnedIn?: string[]; sources?: VersionPlace[] }
>;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const withVersion = (
  text: string,
  before: string,
  after: string,
  version: string,
) =>
  text.replace(
    new RegExp(`(${escape(before)}).*?(${escape(after)})`, 'g'),
    `$1${version}$2`,
  );

export const setVersions = (
  rootDirectory: string,
  lines: VersionLines,
  versions: Record<string, string | undefined>,
) => {
  const read = (file: string) =>
    readFileSync(join(rootDirectory, file), 'utf8');
  const edit = (file: string, change: (text: string) => string) =>
    writeFileSync(join(rootDirectory, file), change(read(file)));

  const pinFiles = Object.values(lines).flatMap(
    ({ manifests, pinnedIn = [] }) => [...manifests, ...pinnedIn],
  );

  for (const [name, { manifests, sources = [] }] of Object.entries(lines)) {
    const version = versions[name];
    if (version === undefined) continue;

    const packageNames = manifests.map(
      (file) => (JSON.parse(read(file)) as { name: string }).name,
    );
    const places: VersionPlace[] = [
      ...manifests.map((file) => ({
        file,
        before: '"version": "',
        after: '"',
      })),
      ...sources,
    ];

    for (const { file, before, after } of places)
      edit(file, (text) => {
        if (!text.includes(before))
          throw new Error(`"${before}" not found in ${file}`);
        return withVersion(text, before, after, version);
      });

    for (const file of pinFiles)
      edit(file, (text) =>
        packageNames.reduce(
          (pinned, packageName) =>
            withVersion(pinned, `"${packageName}": "`, '"', version),
          text,
        ),
      );
  }
};

export const parseVersions = (args: string[], lineNames: string[]) => {
  const { values } = parseArgs({
    args,
    options: Object.fromEntries(
      lineNames.map((name) => [name, { type: 'string' as const }]),
    ),
  });
  const versions = Object.values(values);

  if (versions.length === 0)
    throw new Error(
      `Usage: npm run version:set -- ${lineNames.map((name) => `--${name} <version>`).join(' ')}`,
    );

  const invalid = versions.find(
    (version) =>
      !/^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/.test(version ?? ''),
  );
  if (invalid !== undefined) throw new Error(`"${invalid}" is not a version`);

  return values;
};

export const runSetVersion = (
  rootDirectory: string,
  lines: VersionLines,
  args: string[],
) => {
  setVersions(rootDirectory, lines, parseVersions(args, Object.keys(lines)));

  const install = spawnSync(
    'npm',
    ['install', '--package-lock-only', '--ignore-scripts'],
    { cwd: rootDirectory, stdio: 'inherit' },
  );
  process.exitCode = install.status ?? 1;
};
