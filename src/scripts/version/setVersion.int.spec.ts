import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rootDirectory, versionLines } from './setVersion.ts';
import { setVersions } from './versioning.ts';

const { sources } = versionLines.pongo;
const manifests = [
  ...versionLines.pongo.manifests,
  ...versionLines.dumbo.manifests,
  'packages/testing/package.json',
];

type Manifest = Record<string, unknown> & { name: string; version: string };
type Versions = { pongo?: string; dumbo?: string };

const read = (root: string, file: string) =>
  readFileSync(join(root, file), 'utf8');
const readManifest = (root: string, file: string) =>
  JSON.parse(read(root, file)) as Manifest;

const lineOfPackage = new Map(
  Object.entries(versionLines).flatMap(([line, { manifests }]) =>
    manifests.map((file) => [readManifest(rootDirectory, file).name, line]),
  ),
);
const versionOf = (packageName: string, versions: Versions) =>
  versions[lineOfPackage.get(packageName) as keyof Versions];

const expectedManifest = (file: string, versions: Versions) => {
  const manifest = readManifest(rootDirectory, file);

  return Object.fromEntries(
    Object.entries(manifest).map(([field, value]) => [
      field,
      field === 'version'
        ? (versionOf(manifest.name, versions) ?? value)
        : ['dependencies', 'devDependencies', 'peerDependencies'].includes(
              field,
            )
          ? Object.fromEntries(
              Object.entries(value as Record<string, string>).map(
                ([name, pin]) => [name, versionOf(name, versions) ?? pin],
              ),
            )
          : value,
    ]),
  );
};

describe.each<Versions>([
  { pongo: '9.9.9-test.1', dumbo: '8.8.8-test.1' },
  { dumbo: '8.8.8-test.1' },
])('setVersions with %o on a copy of the repository', (versions) => {
  const copyRoot = mkdtempSync(join(tmpdir(), 'set-version-'));

  beforeAll(() => {
    for (const file of [...manifests, ...sources.map(({ file }) => file)])
      cpSync(join(rootDirectory, file), join(copyRoot, file), {
        recursive: true,
      });

    setVersions(copyRoot, versionLines, versions);
  });

  afterAll(() => rmSync(copyRoot, { recursive: true, force: true }));

  it.each(manifests)(
    'sets the given versions and pins in %s and keeps the rest',
    (file) => {
      expect(readManifest(copyRoot, file)).toEqual(
        expectedManifest(file, versions),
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
});

describe('setVersions', () => {
  it('fails when a file does not contain the version text', () => {
    expect(() =>
      setVersions(
        rootDirectory,
        {
          pongo: {
            manifests: [],
            sources: [
              { file: 'package.json', before: 'MISSING = ', after: ';' },
            ],
          },
        },
        { pongo: '9.9.9-test.1' },
      ),
    ).toThrow('"MISSING = " not found in package.json');
  });
});
