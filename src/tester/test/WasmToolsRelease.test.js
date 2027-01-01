import { WasmToolsRelease } from 'flan-tester/build/WasmToolsRelease.js';

describe('WasmToolsRelease', () => {
  test('names one version, and a checksum for each platform', () => {
    expect(WasmToolsRelease.VERSION).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
    expect(WasmToolsRelease.PLATFORMS)
      .toStrictEqual(['linux-arm64', 'linux-x64']);

    for (const platform of WasmToolsRelease.PLATFORMS) {
      expect(WasmToolsRelease.ARCHIVES[platform]).toMatch(/^[0-9a-f]{64}$/);
    }

    expect(new Set(Object.values(WasmToolsRelease.ARCHIVES)).size)
      .toBe(WasmToolsRelease.PLATFORMS.length);
  });

  test.each`
    arch       | archName
    ${'arm64'} | ${'aarch64'}
    ${'x64'}   | ${'x86_64'}
  `('gets the archive for linux-$arch', ({ arch, archName }) => {
    const version = WasmToolsRelease.VERSION;
    const name    = `wasm-tools-${version}-${archName}-linux`;

    expect(WasmToolsRelease.archiveFor('linux', arch)).toStrictEqual({
      name,
      archiveName: `${name}.tar.gz`,
      url:         'https://github.com/bytecodealliance/wasm-tools/releases/'
        + `download/v${version}/${name}.tar.gz`,
      sha256:      WasmToolsRelease.ARCHIVES[`linux-${arch}`]
    });
  });

  test.each`
    platform       | arch
    ${'darwin'}    | ${'arm64'}
    ${'linux'}     | ${'ppc64'}
    ${'__proto__'} | ${'x'}
  `('has no archive for $platform-$arch', ({ platform, arch }) => {
    expect(WasmToolsRelease.archiveFor(platform, arch)).toBeNull();
  });

  test('states which platforms there are for one which has no archive', () => {
    expect(WasmToolsRelease.unsupportedMessage('darwin', 'arm64')).toBe(
      'Cannot download `wasm-tools` for darwin-arm64: the platform must be one '
      + 'of linux-arm64, linux-x64.');
  });

  test('accepts an archive with the right SHA-256', () => {
    expect(() => WasmToolsRelease.checkDigest('a.tar.gz', '12', '12'))
      .not.toThrow();
  });

  test('throws an error for an archive with another SHA-256, with both', () => {
    expect(() => WasmToolsRelease.checkDigest('a.tar.gz', '12', '34')).toThrow(
      'Cannot use the downloaded a.tar.gz: its SHA-256 must be 12; got 34.');
  });
});
