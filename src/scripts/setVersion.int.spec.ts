import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { versionConfig } from './setVersion.ts';
import { setVersions } from './versioning.ts';

const repositoryRoot = resolve(import.meta.dirname, '..');
const { lines } = versionConfig;
const shellFile = 'packages/pongo/src/commandLine/shell.ts';
const testingManifest = 'packages/testing/package.json';
const allFiles = [
  ...lines.pongo.manifests,
  ...lines.dumbo.manifests,
  testingManifest,
  shellFile,
];
const copies: string[] = [];

type Manifest = {
  version: string;
  dependencies?: Record<string, string>;
};

const read = (root: string, file: string) =>
  readFileSync(join(root, file), 'utf8');

const readManifest = (root: string, file: string) =>
  JSON.parse(read(root, file)) as Manifest;

const copyRepository = () => {
  const copyRoot = mkdtempSync(join(tmpdir(), 'set-version-int-'));
  copies.push(copyRoot);

  for (const file of allFiles) {
    mkdirSync(dirname(join(copyRoot, file)), { recursive: true });
    cpSync(join(repositoryRoot, file), join(copyRoot, file));
  }

  return copyRoot;
};

const pongoDependencies = (root: string) =>
  readManifest(root, 'packages/pongo/package.json').dependencies;

afterAll(() => {
  for (const copy of copies) rmSync(copy, { recursive: true, force: true });
});

describe('set version on a copy of the repository', () => {
  const pongo = '9.9.9-test.1';
  const dumbo = '8.8.8-test.1';

  it('sets the pongo and dumbo versions, their pins and the shell version', () => {
    const copyRoot = copyRepository();

    setVersions(copyRoot, versionConfig, { pongo, dumbo });

    for (const file of lines.pongo.manifests)
      expect(readManifest(copyRoot, file).version).toBe(pongo);
    for (const file of lines.dumbo.manifests)
      expect(readManifest(copyRoot, file).version).toBe(dumbo);
    expect(pongoDependencies(copyRoot)).toEqual({
      ...pongoDependencies(repositoryRoot),
      '@event-driven-io/dumbo': dumbo,
      '@event-driven-io/pongo-shims': pongo,
    });
    expect(read(copyRoot, shellFile)).toContain(
      `Starting Pongo Shell (version: ${pongo})`,
    );
    expect(read(copyRoot, testingManifest)).toBe(
      read(repositoryRoot, testingManifest),
    );
  });

  it('changes only dumbo when only the dumbo version is given', () => {
    const copyRoot = copyRepository();

    setVersions(copyRoot, versionConfig, { dumbo });

    for (const file of lines.dumbo.manifests)
      expect(readManifest(copyRoot, file).version).toBe(dumbo);
    expect(pongoDependencies(copyRoot)).toEqual({
      ...pongoDependencies(repositoryRoot),
      '@event-driven-io/dumbo': dumbo,
    });
    for (const file of [...lines.pongo.manifests, shellFile])
      if (file !== 'packages/pongo/package.json')
        expect(read(copyRoot, file)).toBe(read(repositoryRoot, file));
  });

  it.each(allFiles)('changes only version strings in %s', (file) => {
    const copyRoot = copyRepository();

    setVersions(copyRoot, versionConfig, { pongo, dumbo });

    const linesBefore = read(repositoryRoot, file).split('\n');
    const linesAfter = read(copyRoot, file).split('\n');

    expect(linesAfter).toHaveLength(linesBefore.length);
    linesAfter.forEach((line, index) => {
      const lineBefore = linesBefore[index]!;
      const versionBefore = /\d+\.\d+\.\d+[^"')]*/.exec(lineBefore)?.[0];

      expect(
        versionBefore
          ? line.replace(pongo, versionBefore).replace(dumbo, versionBefore)
          : line,
      ).toBe(lineBefore);
    });
  });
});
