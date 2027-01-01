import { WasmToolsRelease } from 'flan-tester/build/WasmToolsRelease.js';

describe('WasmToolsRelease', () => {
  test('has one release of each tool', () => {
    expect(WasmToolsRelease.ALL.map((r) => r.tool))
      .toStrictEqual(['wasm-tools', 'wasmtime']);
    expect(WasmToolsRelease.ofTool('wasmtime')).toBe(WasmToolsRelease.WASMTIME);
    expect(WasmToolsRelease.ofTool('nope')).toBeNull();
  });

  test.each(WasmToolsRelease.ALL.map((r) => [r.tool, r]))('names one version of `%s`, and a checksum for each platform', (_tool_unused, release) => {
    const sums = [['linux', 'arm64'], ['linux', 'x64']]
      .map(([platform, arch]) => release.archiveFor(platform, arch)?.sha256);

    expect(release.version).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
    expect(release.platforms).toStrictEqual(['linux-arm64', 'linux-x64']);

    for (const sum of sums) {
      expect(sum).toMatch(/^[0-9a-f]{64}$/);
    }

    expect(new Set(sums).size).toBe(sums.length);
  });

  test.each`
    tool            | arch       | name                         | suffix
    ${'wasm-tools'} | ${'arm64'} | ${'wasm-tools-V-aarch64-linux'} | ${'.tar.gz'}
    ${'wasm-tools'} | ${'x64'}   | ${'wasm-tools-V-x86_64-linux'}  | ${'.tar.gz'}
    ${'wasmtime'}   | ${'arm64'} | ${'wasmtime-vV-aarch64-linux'}  | ${'.tar.xz'}
    ${'wasmtime'}   | ${'x64'}   | ${'wasmtime-vV-x86_64-linux'}   | ${'.tar.xz'}
  `('gets the archive of `$tool` for linux-$arch', ({ tool, arch, name, suffix }) => {
    const release     = /** @type {WasmToolsRelease} */ (
      WasmToolsRelease.ofTool(tool));
    const { version } = release;
    const fullName    = name.replace('V', version);

    expect(release.archiveFor('linux', arch)).toMatchObject({
      name:        fullName,
      archiveName: `${fullName}${suffix}`,
      url:         `https://github.com/bytecodealliance/${tool}/releases/`
        + `download/v${version}/${fullName}${suffix}`
    });
  });

  test.each`
    platform       | arch
    ${'darwin'}    | ${'arm64'}
    ${'linux'}     | ${'ppc64'}
    ${'__proto__'} | ${'x'}
  `('has no archive for $platform-$arch', ({ platform, arch }) => {
    expect(WasmToolsRelease.WASMTIME.archiveFor(platform, arch)).toBeNull();
  });

  test('states which platforms there are for one which has no archive', () => {
    expect(WasmToolsRelease.WASMTIME.unsupportedMessage('darwin', 'arm64')).toBe(
      'Cannot download `wasmtime` for darwin-arm64: the platform must be one '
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
