import { describe, expect, it } from 'vitest';
import { parseVersions } from './versioning.ts';

describe('parseVersions', () => {
  it('reads only the versions that are given', () => {
    expect(
      parseVersions(['--dumbo', '0.13.0-rc.4'], ['pongo', 'dumbo']),
    ).toEqual({ dumbo: '0.13.0-rc.4' });
  });

  it.each(['1.0.0', '1.0.0-rc.1', '0.43.0-beta.54'])(
    'accepts %j as a version',
    (version) => {
      expect(parseVersions(['--emmett', version], ['emmett'])).toEqual({
        emmett: version,
      });
    },
  );

  it.each(['', '1.0', 'v1.0.0', '1.0.0-', 'next'])(
    'fails for %j as a version',
    (version) => {
      expect(() => parseVersions(['--emmett', version], ['emmett'])).toThrow(
        `"${version}" is not a version`,
      );
    },
  );

  it('fails with the usage when no version is given', () => {
    expect(() => parseVersions([], ['pongo', 'dumbo'])).toThrow(
      'Usage: npm run version:set -- --pongo <version> --dumbo <version>',
    );
  });

  it('fails for an unknown version line', () => {
    expect(() => parseVersions(['--almanac', '1.0.0'], ['emmett'])).toThrow();
  });
});
