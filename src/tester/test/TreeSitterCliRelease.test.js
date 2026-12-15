import { TreeSitterCliRelease } from 'flan-tester/build/TreeSitterCliRelease.js';

describe('TreeSitterCliRelease', () => {
  test('names one version, and a checksum for each platform', () => {
    expect(TreeSitterCliRelease.VERSION).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
    expect(TreeSitterCliRelease.PLATFORMS).toStrictEqual(
      ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
    expect(TreeSitterCliRelease.BASE_URL).toBe(
      'https://github.com/tree-sitter/tree-sitter/releases/download/'
      + `v${TreeSitterCliRelease.VERSION}`);

    for (const platform of TreeSitterCliRelease.PLATFORMS) {
      expect(TreeSitterCliRelease.ASSETS[platform]).toMatch(/^[0-9a-f]{64}$/);
    }

    expect(new Set(Object.values(TreeSitterCliRelease.ASSETS)).size)
      .toBe(TreeSitterCliRelease.PLATFORMS.length);
  });

  test.each`
    platform    | arch       | assetName
    ${'darwin'} | ${'arm64'} | ${'tree-sitter-macos-arm64.gz'}
    ${'darwin'} | ${'x64'}   | ${'tree-sitter-macos-x64.gz'}
    ${'linux'}  | ${'arm64'} | ${'tree-sitter-linux-arm64.gz'}
    ${'linux'}  | ${'x64'}   | ${'tree-sitter-linux-x64.gz'}
  `('gets the asset for $platform-$arch', ({ platform, arch, assetName }) => {
    expect(TreeSitterCliRelease.assetFor(platform, arch)).toStrictEqual({
      assetName,
      sha256: TreeSitterCliRelease.ASSETS[`${platform}-${arch}`]
    });
  });

  test.each`
    platform       | arch
    ${'win32'}     | ${'x64'}
    ${'linux'}     | ${'ppc64'}
    ${'darwin'}    | ${'ia32'}
    ${'__proto__'} | ${'x'}
  `('has no asset for $platform-$arch', ({ platform, arch }) => {
    expect(TreeSitterCliRelease.assetFor(platform, arch)).toBeNull();
  });

  test('says which platforms there are for one it does not support', () => {
    expect(TreeSitterCliRelease.unsupportedMessage('win32', 'x64')).toBe(
      'Cannot install the Tree-sitter CLI on win32-x64: the platform must '
      + 'be one of darwin-arm64, darwin-x64, linux-arm64, linux-x64.');
  });

  test('accepts the version it has the checksums of', () => {
    expect(() => TreeSitterCliRelease.checkVersion(
      TreeSitterCliRelease.VERSION)).not.toThrow();
  });

  test('rejects another version, naming both and where to look', () => {
    expect(() => TreeSitterCliRelease.checkVersion('0.0.1')).toThrow(
      'Cannot check the Tree-sitter CLI 0.0.1 (the version that '
      + 'src/editors/package-lock.json pins): '
      + 'src/tester/build/TreeSitterCliRelease.js has the checksums of '
      + `${TreeSitterCliRelease.VERSION}. To change them, see "The `
      + 'Tree-sitter CLI" in docs/development/building.md.');
  });

  test('accepts an asset with the expected SHA-256', () => {
    const sha256 = TreeSitterCliRelease.ASSETS['linux-x64'];

    expect(() => TreeSitterCliRelease.checkDigest('a.gz', sha256, sha256))
      .not.toThrow();
  });

  test('rejects an asset with another SHA-256, naming both', () => {
    const sha256 = 'a'.repeat(64);
    const actual = 'b'.repeat(64);

    expect(() => TreeSitterCliRelease.checkDigest('a.gz', sha256, actual))
      .toThrow(`Cannot use the downloaded a.gz: its SHA-256 must be ${
        sha256}; got ${actual}.`);
  });
});
