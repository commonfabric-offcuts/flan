/**
 * The release of Node that the standalone `fvi` and `flan` binaries are built
 * with and hold: one named version, with the SHA-256 of its official archive
 * for each platform the standalone build supports. This is the one place the
 * version and the checksums are written; `sea-node.js` downloads and checks
 * by it. "The Node of the standalone build" in
 * `docs/development/building.md` says when and how to change them.
 */
export class SeaNodeRelease {
  //
  // Static members
  //

  /** @type {string} The version, as `node --version` prints it. */
  static VERSION = 'v26.13.1';

  /**
   * @type {Readonly<Record<string, string>>} The SHA-256, in lowercase hex,
   * of the official archive for each supported platform, by
   * `<platform>-<arch>` as Node names them (`process.platform` and
   * `process.arch`). Each is the archive
   * `node-<version>-<platform>-<arch>.tar.gz` of
   * `https://nodejs.org/dist/<version>/`, as that directory's
   * `SHASUMS256.txt` lists it.
   */
  static ARCHIVES = Object.freeze({
    'darwin-arm64':
      'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
    'darwin-x64':
      '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
    'linux-arm64':
      '80a330b35415382878df18d41afbd106ea89bfb3be0087d6608e289a14c5cc7d',
    'linux-x64':
      '518674de2b621728a5e4486f5fb3b7d2900bb3cc4aa97969edaa463db99f9778'
  });

  /**
   * @type {ReadonlyArray<string>} The supported platforms, each as
   * `<platform>-<arch>`.
   */
  static PLATFORMS = Object.freeze(Object.keys(SeaNodeRelease.ARCHIVES));

  /**
   * @type {string} Where the release's archives are, with no final slash.
   */
  static BASE_URL = `https://nodejs.org/dist/${SeaNodeRelease.VERSION}`;

  /**
   * Gets the official archive for a platform: the build's name (which is
   * the directory the archive unpacks to), the archive's name, and its
   * SHA-256.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {?{ name: string, archiveName: string, sha256: string }} The
   *   archive, or `null` if the standalone build does not support the
   *   platform.
   */
  static archiveFor(platform, arch) {
    const key = `${platform}-${arch}`;

    if (!Object.hasOwn(SeaNodeRelease.ARCHIVES, key)) {
      return null;
    }

    const name = `node-${SeaNodeRelease.VERSION}-${key}`;

    return Object.freeze({
      name,
      archiveName: `${name}.tar.gz`,
      sha256:      SeaNodeRelease.ARCHIVES[key]
    });
  }

  /**
   * Checks the SHA-256 of a downloaded archive against the one here.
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
   * Makes the message for a platform the standalone build does not support.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {string} The message.
   */
  static unsupportedMessage(platform, arch) {
    return `Cannot build the standalone binary on ${platform}-${arch}: the `
      + `platform must be one of ${SeaNodeRelease.PLATFORMS.join(', ')}.`;
  }

  static {
    Object.freeze(this);
  }
}
