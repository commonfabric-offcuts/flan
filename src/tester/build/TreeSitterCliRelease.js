/**
 * The release of the Tree-sitter CLI that the editor tooling runs: the
 * version that the editor tooling's lockfile pins (`tree-sitter-cli`, in
 * `src/editors/package-lock.json`), with the SHA-256 of the CLI's release
 * asset for each platform the tooling supports. This is the one place the
 * checksums are written; `tree-sitter-cli.js` downloads and checks by it.
 * "The Tree-sitter CLI" in `docs/development/building.md` says how to change
 * them when the pinned version changes.
 */
export class TreeSitterCliRelease {
  //
  // Static members
  //

  /**
   * @type {string} The version, as the `tree-sitter-cli` package names it,
   * which must be the version that the lockfile pins.
   */
  static VERSION = '0.27.3';

  /**
   * @type {Readonly<Record<string, string>>} The SHA-256, in lowercase hex,
   * of the release asset for each supported platform, by `<platform>-<arch>`
   * as Node names them (`process.platform` and `process.arch`). Each is the
   * gzipped binary `tree-sitter-<os>-<arch>.gz` of the Tree-sitter project's
   * GitHub release `v<version>` (see `assetFor()`), which is what the
   * package's own install script downloads.
   */
  static ASSETS = Object.freeze({
    'darwin-arm64':
      '81bf1414c73c7256cf30bf4c82a9f962b1aee49fa610ff540c5459d02fffba28',
    'darwin-x64':
      '453ba0fee336703215130066b346b12912b15146bedb9fe16d72dbc02b2bdc10',
    'linux-arm64':
      'e6f441fac912f570d5acb20102207d72ed7dd45ce4f14db6396e1a72efbbb1e5',
    'linux-x64':
      '7e2749220beb2aa6cfdde777b71539bd6dfbbcaf6ad5ecf5c2fe19eeeabb2c6e'
  });

  /**
   * @type {ReadonlyArray<string>} The supported platforms, each as
   * `<platform>-<arch>`.
   */
  static PLATFORMS = Object.freeze(Object.keys(TreeSitterCliRelease.ASSETS));

  /**
   * @type {string} Where the release's assets are, with no final slash.
   */
  static BASE_URL = 'https://github.com/tree-sitter/tree-sitter/releases/'
    + `download/v${TreeSitterCliRelease.VERSION}`;

  /**
   * @type {Readonly<Record<string, string>>} The operating system's name in
   * the release's asset names, by Node's name for it.
   */
  static #OS_NAMES = Object.freeze({ darwin: 'macos', linux: 'linux' });

  /**
   * Gets the release asset for a platform: its name and its SHA-256.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {?{ assetName: string, sha256: string }} The asset, or `null` if
   *   the editor tooling does not support the platform.
   */
  static assetFor(platform, arch) {
    const key = `${platform}-${arch}`;

    if (!Object.hasOwn(TreeSitterCliRelease.ASSETS, key)) {
      return null;
    }

    const osName = TreeSitterCliRelease.#OS_NAMES[platform];

    return Object.freeze({
      assetName: `tree-sitter-${osName}-${arch}.gz`,
      sha256:    TreeSitterCliRelease.ASSETS[key]
    });
  }

  /**
   * Checks that the installed `tree-sitter-cli` package is of the version
   * whose checksums are here.
   *
   * @param {string} installed The installed package's version.
   * @throws {Error} Thrown if it is another version.
   */
  static checkVersion(installed) {
    if (installed !== TreeSitterCliRelease.VERSION) {
      throw new Error(
        `Cannot check the Tree-sitter CLI ${installed} (the version that `
        + 'src/editors/package-lock.json pins): '
        + 'src/tester/build/TreeSitterCliRelease.js has the checksums of '
        + `${TreeSitterCliRelease.VERSION}. To change them, see "The `
        + 'Tree-sitter CLI" in docs/development/building.md.');
    }
  }

  /**
   * Checks the SHA-256 of a downloaded asset against the one here.
   *
   * @param {string} assetName The asset's name.
   * @param {string} sha256 The SHA-256 the asset must have.
   * @param {string} actual The SHA-256 of what was downloaded.
   * @throws {Error} Thrown if they differ.
   */
  static checkDigest(assetName, sha256, actual) {
    if (actual !== sha256) {
      throw new Error(
        `Cannot use the downloaded ${assetName}: its SHA-256 must be `
        + `${sha256}; got ${actual}.`);
    }
  }

  /**
   * Makes the message for a platform the editor tooling does not support.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {string} The message.
   */
  static unsupportedMessage(platform, arch) {
    return `Cannot install the Tree-sitter CLI on ${platform}-${arch}: the `
      + `platform must be one of ${TreeSitterCliRelease.PLATFORMS.join(', ')}.`;
  }

  static {
    Object.freeze(this);
  }
}
