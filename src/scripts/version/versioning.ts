import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

type VersionPlace = { file: string; before: string; after: string };

export type VersionConfig = {
  lines: Record<string, { packages?: string[]; sources?: VersionPlace[] }>;
  excluded?: string[];
  pinnedIn?: string[];
};

type Manifest = {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const dependencyTypes = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
] as const;

const npm = (prefix: string, args: string[]) => {
  const result = spawnSync('npm', [...args, '--prefix', prefix], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.status !== 0)
    throw new Error(`npm ${args.join(' ')} failed in ${prefix}`);
  return result.stdout;
};

const withVersion = (text: string, place: VersionPlace, version: string) => {
  const start = text.indexOf(place.before);
  if (start === -1)
    throw new Error(`"${place.before}" not found in ${place.file}`);
  const versionStart = start + place.before.length;
  const versionEnd = text.indexOf(place.after, versionStart);

  return text.slice(0, versionStart) + version + text.slice(versionEnd);
};

export const setVersions = (
  rootDirectory: string,
  { lines, excluded = [], pinnedIn = [] }: VersionConfig,
  versions: Record<string, string | undefined>,
) => {
  const readManifest = (directory: string) =>
    JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8'),
    ) as Manifest;

  for (const [line, { sources = [] }] of Object.entries(lines)) {
    const version = versions[line];
    if (version === undefined) continue;

    for (const place of sources) {
      const path = join(rootDirectory, place.file);
      writeFileSync(
        path,
        withVersion(readFileSync(path, 'utf8'), place, version),
      );
    }
  }

  const workspaces = JSON.parse(
    npm(rootDirectory, ['query', '.workspace', '--package-lock-only']),
  ) as Manifest[];
  const [mainLine] = Object.keys(lines);

  const versionOf = (packageName: string) => {
    if (!workspaces.some(({ name }) => name === packageName)) return undefined;
    if (excluded.includes(packageName)) return undefined;

    const line =
      Object.entries(lines).find(([, { packages }]) =>
        packages?.includes(packageName),
      )?.[0] ?? mainLine;

    return line === undefined ? undefined : versions[line];
  };

  const setInManifest = (
    prefix: string,
    manifest: Manifest,
    version: string | undefined,
    args: string[] = [],
  ) => {
    const changes = [
      ...(version === undefined ? [] : [`version=${version}`]),
      ...dependencyTypes.flatMap((type) =>
        Object.keys(manifest[type] ?? {}).flatMap((name) => {
          const pin = versionOf(name);
          return pin === undefined ? [] : [`${type}.${name}=${pin}`];
        }),
      ),
    ];

    if (changes.length > 0) npm(prefix, ['pkg', 'set', ...changes, ...args]);
  };

  setInManifest(
    rootDirectory,
    readManifest(rootDirectory),
    mainLine === undefined ? undefined : versions[mainLine],
  );

  for (const workspace of workspaces)
    setInManifest(rootDirectory, workspace, versionOf(workspace.name), [
      '--workspace',
      workspace.name,
    ]);

  for (const file of pinnedIn) {
    const directory = join(rootDirectory, dirname(file));
    setInManifest(directory, readManifest(directory), undefined);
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
  config: VersionConfig,
  args: string[],
) => {
  setVersions(
    rootDirectory,
    config,
    parseVersions(args, Object.keys(config.lines)),
  );

  npm(rootDirectory, ['install', '--package-lock-only', '--ignore-scripts']);
};
