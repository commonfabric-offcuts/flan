/**
 * The release of `wasm-tools` that CI runs, which is the oldest that the
 * project supports: its version, with the SHA-256 of its archive for each kind
 * of runner. This is the one place where the version and the checksums are
 * written. `wasm-tools.js` downloads and checks by it, and
 * `scripts/lib/dev-common.sh` reads the version from the text of this file, to
 * check what is installed. "Updating the supported versions of Rust and the
 * WASM tools" in `docs/development/building.md` states how to change them.
 */
export class WasmToolsRelease {
  //
  // Static members
  //

  /** @type {string} The version. */
  static VERSION = '1.262.0';

  /**
   * @type {Readonly<Record<string, string>>} The SHA-256, in lowercase hex,
   * of the release's archive for each supported platform, by
   * `<platform>-<arch>` as Node names them (`process.platform` and
   * `process.arch`). See `archiveFor()` for the archives' names.
   */
  static ARCHIVES = Object.freeze({
    'linux-arm64':
      '729dc47a114305ed60873ce6199d403eed1da89c3aa2367eef292da358b1e8d3',
    'linux-x64':
      '655b8df67d54c3ef9b52fc237c4e94bbfbb5f5f43825245cb0940a7002a9ed65'
  });

  /**
   * @type {ReadonlyArray<string>} The supported platforms, each as
   * `<platform>-<arch>`.
   */
  static PLATFORMS = Object.freeze(Object.keys(WasmToolsRelease.ARCHIVES));

  /**
   * @type {string} Where the project's releases' files are, with no final
   * slash.
   */
  static BASE_URL =
    'https://github.com/bytecodealliance/wasm-tools/releases/download';

  /**
   * @type {Readonly<Record<string, string>>} The architecture's name in the
   * names of the archives, by Node's name for it.
   */
  static #ARCH_NAMES = Object.freeze({ arm64: 'aarch64', x64: 'x86_64' });

  /**
   * Gets the archive for a platform: the name of the directory in it which
   * holds `wasm-tools`, its own name, its URL, and its SHA-256.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {?{ name: string, archiveName: string, url: string,
   *   sha256: string }} The archive, or `null` if there is no checksum for the
   *   platform.
   */
  static archiveFor(platform, arch) {
    const key = `${platform}-${arch}`;

    if (!Object.hasOwn(WasmToolsRelease.ARCHIVES, key)) {
      return null;
    }

    return Object.freeze({
      ...WasmToolsRelease.namesFor(WasmToolsRelease.VERSION, platform, arch),
      sha256: WasmToolsRelease.ARCHIVES[key]
    });
  }

  /**
   * Checks the SHA-256 of a downloaded archive against the one it must have.
   *
   * @param {string} archiveName The archive's name.
   * @param {string} sha256 The SHA-256 the archive must have.
   * @param {string} actual The SHA-256 of what was downloaded.
   * @throws {Error} Thrown if they differ.
   */
  static checkDigest(archiveName, sha256, actual) {
    if (actual !== sha256) {
      throw new Error(
        `Cannot use the downloaded ${archiveName}: its SHA-256 must be `
        + `${sha256}; got ${actual}.`);
    }
  }

  /**
   * Gets the names of a version's archive for a supported platform, whether or
   * not the version is the one here.
   *
   * @param {string} version The version.
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {{ name: string, archiveName: string, url: string }} The names,
   *   as from `archiveFor()`.
   */
  static namesFor(version, platform, arch) {
    const archName    = WasmToolsRelease.#ARCH_NAMES[arch];
    const name        = `wasm-tools-${version}-${archName}-${platform}`;
    const archiveName = `${name}.tar.gz`;

    return {
      name,
      archiveName,
      url: `${WasmToolsRelease.BASE_URL}/v${version}/${archiveName}`
    };
  }

  /**
   * Makes the message for a platform which has no checksum here.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {string} The message.
   */
  static unsupportedMessage(platform, arch) {
    return `Cannot download \`wasm-tools\` for ${platform}-${arch}: the `
      + `platform must be one of ${WasmToolsRelease.PLATFORMS.join(', ')}.`;
  }

  static {
    Object.freeze(this);
  }
}
