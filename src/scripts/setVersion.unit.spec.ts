import { describe, expect, it } from 'vitest';
import {
  isVersion,
  withPackageVersion,
  withPinnedVersions,
  withShellVersion,
} from './setVersion.ts';

const manifest = `{
  "name": "@event-driven-io/pongo",
  "version": "0.17.0-rc.3",
  "dependencies": {
    "@event-driven-io/dumbo": "0.13.0-rc.3",
    "@event-driven-io/pongo-shims": "0.17.0-rc.3",
    "commander": "^14.0.0"
  }
}
`;

describe('set version', () => {
  it.each(['1.0.0', '0.17.0-rc.4', '0.13.0-beta.60', '10.20.30'])(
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
    expect(withPackageVersion(manifest, '0.17.0-rc.4')).toBe(
      manifest.replace('"version": "0.17.0-rc.3"', '"version": "0.17.0-rc.4"'),
    );
  });

  it('fails when the manifest has no package version', () => {
    expect(() =>
      withPackageVersion('{ "name": "no-version" }', '0.17.0-rc.4'),
    ).toThrow('No "version" field found');
  });

  it('pins the given packages to the version and leaves other pins unchanged', () => {
    expect(
      withPinnedVersions(manifest, ['@event-driven-io/dumbo'], '0.13.0-rc.4'),
    ).toBe(`{
  "name": "@event-driven-io/pongo",
  "version": "0.17.0-rc.3",
  "dependencies": {
    "@event-driven-io/dumbo": "0.13.0-rc.4",
    "@event-driven-io/pongo-shims": "0.17.0-rc.3",
    "commander": "^14.0.0"
  }
}
`);
  });

  it('changes the version shown by the Pongo shell', () => {
    expect(
      withShellVersion(
        `console.log(color.green('Starting Pongo Shell (version: 0.17.0-rc.3)'));\n`,
        '0.17.0-rc.4',
      ),
    ).toBe(
      `console.log(color.green('Starting Pongo Shell (version: 0.17.0-rc.4)'));\n`,
    );
  });

  it('fails when the shell does not show a version', () => {
    expect(() =>
      withShellVersion(`console.log('Starting Pongo Shell');\n`, '0.17.0-rc.4'),
    ).toThrow('No Pongo Shell version found');
  });
});
