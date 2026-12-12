import { describe, expect, it } from 'vitest';
import {
  isVersion,
  parseVersions,
  withPackageVersion,
  withPinnedVersions,
  withSourceVersion,
} from './versioning.ts';

const manifest = `{
  "name": "@event-driven-io/emmett-postgresql",
  "version": "0.43.0-rc.3",
  "devDependencies": {
    "@event-driven-io/emmett-testcontainers": "0.43.0-rc.3"
  },
  "peerDependencies": {
    "@event-driven-io/dumbo": "0.13.0-rc.3",
    "@event-driven-io/emmett": "0.43.0-rc.3"
  }
}
`;

describe('versioning', () => {
  it.each(['1.0.0', '1.0.0-rc.1', '0.43.0-beta.54', '10.20.30'])(
    'accepts %j as a version',
    (version) => {
      expect(isVersion(version)).toBe(true);
    },
  );

  it.each(['', '1.0', 'v1.0.0', '1.0.0-', 'rc', '1.0.0 '])(
    'does not accept %j as a version',
    (version) => {
      expect(isVersion(version)).toBe(false);
    },
  );

  it('changes the package version and keeps the rest of the manifest', () => {
    expect(withPackageVersion(manifest, '1.0.0-rc.1')).toBe(
      manifest.replace('"version": "0.43.0-rc.3"', '"version": "1.0.0-rc.1"'),
    );
  });

  it('fails when the manifest has no package version', () => {
    expect(() =>
      withPackageVersion('{ "name": "no-version" }', '1.0.0-rc.1'),
    ).toThrow('No "version" field found');
  });

  it('pins the given packages to the version in every dependency list and leaves other pins unchanged', () => {
    expect(
      withPinnedVersions(
        manifest,
        ['@event-driven-io/emmett', '@event-driven-io/emmett-testcontainers'],
        '1.0.0-rc.1',
      ),
    ).toBe(`{
  "name": "@event-driven-io/emmett-postgresql",
  "version": "0.43.0-rc.3",
  "devDependencies": {
    "@event-driven-io/emmett-testcontainers": "1.0.0-rc.1"
  },
  "peerDependencies": {
    "@event-driven-io/dumbo": "0.13.0-rc.3",
    "@event-driven-io/emmett": "1.0.0-rc.1"
  }
}
`);
  });

  it('changes the version between the given texts in a source file', () => {
    expect(
      withSourceVersion(
        `console.log('Starting Pongo Shell (version: 0.17.0-rc.3)');\n`,
        { before: 'Starting Pongo Shell (version: ', after: ')' },
        '0.17.0-rc.4',
      ),
    ).toBe(`console.log('Starting Pongo Shell (version: 0.17.0-rc.4)');\n`);
  });

  it('fails when the source file does not contain the version texts', () => {
    expect(() =>
      withSourceVersion(
        `const OTHER = '0.43.0';\n`,
        { before: "const EMMETT_INSTRUMENTATION_VERSION = '", after: "'" },
        '1.0.0-rc.1',
      ),
    ).toThrow(`No version found after "const EMMETT_INSTRUMENTATION_VERSION`);
  });

  it('reads one version per version line from the command line', () => {
    expect(
      parseVersions(
        ['--pongo', '0.17.0-rc.4', '--dumbo', '0.13.0-rc.4'],
        ['pongo', 'dumbo'],
      ),
    ).toEqual({ pongo: '0.17.0-rc.4', dumbo: '0.13.0-rc.4' });
  });

  it('reads only the versions that are given', () => {
    expect(
      parseVersions(['--dumbo', '0.13.0-rc.4'], ['pongo', 'dumbo']),
    ).toEqual({ dumbo: '0.13.0-rc.4' });
  });

  it('fails when no version is given', () => {
    expect(() => parseVersions([], ['pongo', 'dumbo'])).toThrow(
      'Usage: npm run version:set -- --pongo <version> --dumbo <version>',
    );
  });

  it('fails when a given version is not a version', () => {
    expect(() => parseVersions(['--emmett', 'next'], ['emmett'])).toThrow(
      '"next" is not a version',
    );
  });

  it('fails for an unknown version line', () => {
    expect(() => parseVersions(['--almanac', '1.0.0'], ['emmett'])).toThrow();
  });
});
