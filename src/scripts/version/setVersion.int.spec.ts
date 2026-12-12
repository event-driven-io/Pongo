import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rootDirectory, versionConfig } from './setVersion.ts';
import { setVersions } from './versioning.ts';

type Manifest = Record<string, unknown> & { name: string };
type Versions = { pongo?: string; dumbo?: string };

const read = (root: string, file: string) =>
  readFileSync(join(root, file), 'utf8');
const readManifest = (root: string, file: string) =>
  JSON.parse(read(root, file)) as Manifest;

const workspaceManifests = (
  JSON.parse(read(rootDirectory, 'package.json')) as { workspaces: string[] }
).workspaces.map((workspace) => `${workspace}/package.json`);
const { sources } = versionConfig.lines.pongo;
const files = [
  'package.json',
  'package-lock.json',
  ...workspaceManifests,
  ...sources.map(({ file }) => file),
];
const lineOfPackage = new Map<string, keyof Versions | undefined>(
  workspaceManifests.map((file) => {
    const { name } = readManifest(rootDirectory, file);
    return [
      name,
      name === '@event-driven-io/dumbo'
        ? 'dumbo'
        : name === '@event-driven-io/testing'
          ? undefined
          : 'pongo',
    ];
  }),
);
const dependencyTypes = ['dependencies', 'devDependencies', 'peerDependencies'];

const dependencies = (manifest: Manifest, type: string) =>
  Object.entries((manifest[type] ?? {}) as Record<string, string>);

const withAllDependencyTypes = (manifest: Manifest) => ({
  ...manifest,
  ...Object.fromEntries(
    dependencyTypes.map((type) => [
      type,
      Object.fromEntries(dependencies(manifest, type)),
    ]),
  ),
});

const expectedManifest = (
  manifest: Manifest,
  ownVersion: string | undefined,
  versions: Versions,
) => {
  const versionOf = (name: string) => {
    const line = lineOfPackage.get(name);
    return line === undefined ? undefined : versions[line];
  };

  return {
    ...manifest,
    ...(ownVersion && { version: ownVersion }),
    ...Object.fromEntries(
      dependencyTypes.map((type) => [
        type,
        Object.fromEntries(
          dependencies(manifest, type).map(([name, pin]) => [
            name,
            versionOf(name) ?? pin,
          ]),
        ),
      ]),
    ),
  };
};

const originals = files.map((file) => [file, read(rootDirectory, file)]);

describe.each<Versions>([
  { pongo: '9.9.9-test.1', dumbo: '8.8.8-test.1' },
  { dumbo: '8.8.8-test.1' },
])('setVersions with %o on a copy of the repository', (versions) => {
  const copyRoot = mkdtempSync(join(tmpdir(), 'set-version-'));

  beforeAll(() => {
    for (const file of files)
      cpSync(join(rootDirectory, file), join(copyRoot, file), {
        recursive: true,
      });

    setVersions(copyRoot, versionConfig, versions);
  }, 60_000);

  afterAll(() => rmSync(copyRoot, { recursive: true, force: true }));

  it('sets the pongo version in the root package.json', () => {
    expect(
      withAllDependencyTypes(readManifest(copyRoot, 'package.json')),
    ).toEqual(
      expectedManifest(
        readManifest(rootDirectory, 'package.json'),
        versions.pongo,
        versions,
      ),
    );
  });

  it.each(workspaceManifests)(
    'sets the given versions and pins in %s and keeps the rest',
    (file) => {
      const manifest = readManifest(rootDirectory, file);
      const line = lineOfPackage.get(manifest.name);

      expect(withAllDependencyTypes(readManifest(copyRoot, file))).toEqual(
        expectedManifest(
          manifest,
          line === undefined ? undefined : versions[line],
          versions,
        ),
      );
    },
  );

  it.each(sources)(
    'sets the version in $file only when the pongo version is given',
    ({ file, before, after }) => {
      const original = read(rootDirectory, file);
      const start = original.indexOf(before) + before.length;
      const end = original.indexOf(after, start);

      expect(read(copyRoot, file)).toBe(
        versions.pongo
          ? original.slice(0, start) + versions.pongo + original.slice(end)
          : original,
      );
    },
  );

  it.each(originals)('leaves the real %s unchanged', (file, original) => {
    expect(read(rootDirectory, file)).toBe(original);
  });
});

describe('setVersions', () => {
  it('fails before changing anything when a file does not contain the version text', () => {
    const copyRoot = mkdtempSync(join(tmpdir(), 'set-version-'));
    cpSync(join(rootDirectory, 'package.json'), join(copyRoot, 'package.json'));

    try {
      expect(() =>
        setVersions(
          copyRoot,
          {
            lines: {
              pongo: {
                sources: [
                  { file: 'package.json', before: 'MISSING = ', after: ';' },
                ],
              },
            },
          },
          { pongo: '9.9.9-test.1' },
        ),
      ).toThrow('"MISSING = " not found in package.json');
      expect(read(copyRoot, 'package.json')).toBe(
        read(rootDirectory, 'package.json'),
      );
    } finally {
      rmSync(copyRoot, { recursive: true, force: true });
    }
  });
});
