import { SeaNodeRelease } from 'fabrival-tester/build/SeaNodeRelease.js';

describe('SeaNodeRelease', () => {
  test('names one version, and a checksum for each platform', () => {
    expect(SeaNodeRelease.VERSION).toMatch(/^v[1-9][0-9]*\.[0-9]+\.[0-9]+$/);
    expect(SeaNodeRelease.PLATFORMS).toStrictEqual(
      ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
    expect(SeaNodeRelease.BASE_URL)
      .toBe(`https://nodejs.org/dist/${SeaNodeRelease.VERSION}`);

    for (const platform of SeaNodeRelease.PLATFORMS) {
      expect(SeaNodeRelease.ARCHIVES[platform]).toMatch(/^[0-9a-f]{64}$/);
    }

    expect(new Set(Object.values(SeaNodeRelease.ARCHIVES)).size)
      .toBe(SeaNodeRelease.PLATFORMS.length);
  });

  test('gets the archive for a supported platform', () => {
    const version = SeaNodeRelease.VERSION;

    expect(SeaNodeRelease.archiveFor('linux', 'x64')).toStrictEqual({
      name:        `node-${version}-linux-x64`,
      archiveName: `node-${version}-linux-x64.tar.gz`,
      sha256:      SeaNodeRelease.ARCHIVES['linux-x64']
    });
  });

  test.each`
    platform     | arch
    ${'win32'}   | ${'x64'}
    ${'linux'}   | ${'s390x'}
    ${'darwin'}  | ${'ppc64'}
    ${'__proto__'} | ${'x'}
  `('has no archive for $platform-$arch', ({ platform, arch }) => {
    expect(SeaNodeRelease.archiveFor(platform, arch)).toBeNull();
  });

  test('says which platforms there are for one it does not support', () => {
    expect(SeaNodeRelease.unsupportedMessage('win32', 'x64')).toBe(
      'Cannot build the standalone binary on win32-x64: the platform must '
      + 'be one of darwin-arm64, darwin-x64, linux-arm64, linux-x64.');
  });

  test('accepts an archive with the expected SHA-256', () => {
    const sha256 = SeaNodeRelease.ARCHIVES['darwin-arm64'];

    expect(() => SeaNodeRelease.checkDigest('a.tar.gz', sha256, sha256))
      .not.toThrow();
  });

  test('rejects an archive with another SHA-256, naming both', () => {
    const sha256 = 'a'.repeat(64);
    const actual = 'b'.repeat(64);

    expect(() => SeaNodeRelease.checkDigest('a.tar.gz', sha256, actual))
      .toThrow(`Cannot use the downloaded a.tar.gz: its SHA-256 must be ${
        sha256}; got ${actual}.`);
  });
});
