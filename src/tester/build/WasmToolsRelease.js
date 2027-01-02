/**
 * The release of each WASM tool that CI runs: its version, with the SHA-256 of
 * its archive for each kind of runner. This is the one place where those are
 * written. `wasm-tools.js` downloads and checks by it. That of `wasm-tools` is
 * the oldest that the project supports, which `scripts/lib/dev-common.sh` reads
 * from the text of this file, to check what is installed. That of `wasmtime` is
 * the newest of the oldest line of releases that the project supports, which
 * that script has itself. "Updating the supported versions of Rust and the
 * WASM tools" in `docs/development/building.md` states how to change them.
 */
export class WasmToolsRelease {
  /** @type {string} The tool's name, which is its command's too. */
  #tool;

  /** @type {string} The version. */
  #version;

  /**
   * @type {Readonly<Record<string, string>>} The SHA-256, in lowercase hex,
   * of the release's archive for each supported platform, by
   * `<platform>-<arch>` as Node names them (`process.platform` and
   * `process.arch`). See {@link #archiveFor} for the archives' names.
   */
  #archives;

  /**
   * Constructs an instance. Use one of the static properties.
   *
   * @param {string} tool The tool's name.
   * @param {string} version The version.
   * @param {Record<string, string>} archives The SHA-256 of the archive for
   *   each supported platform.
   */
  constructor(tool, version, archives) {
    this.#tool     = tool;
    this.#version  = version;
    this.#archives = Object.freeze({ ...archives });
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The supported platforms, each as
   * `<platform>-<arch>`.
   */
  get platforms() {
    return Object.freeze(Object.keys(this.#archives));
  }

  /** @returns {string} The tool's name, which is its command's too. */
  get tool() {
    return this.#tool;
  }

  /** @returns {string} The version. */
  get version() {
    return this.#version;
  }

  /**
   * Gets the archive for a platform: the name of the directory in it which
   * holds the tool, its own name, its URL, and its SHA-256.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {?{ name: string, archiveName: string, url: string,
   *   sha256: string }} The archive, or `null` if there is no checksum for the
   *   platform.
   */
  archiveFor(platform, arch) {
    const key = `${platform}-${arch}`;

    if (!Object.hasOwn(this.#archives, key)) {
      return null;
    }

    return Object.freeze({
      ...this.namesFor(this.#version, platform, arch),
      sha256: this.#archives[key]
    });
  }

  /**
   * Gets the names of a version's archive for a supported platform, whether or
   * not the version is the one here.
   *
   * @param {string} version The version.
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {{ name: string, archiveName: string, url: string }} The names,
   *   as from {@link #archiveFor}.
   */
  namesFor(version, platform, arch) {
    const { prefix, suffix } = WasmToolsRelease.#NAMES[this.#tool];

    const archName    = WasmToolsRelease.#ARCH_NAMES[arch];
    const name        = `${prefix}${version}-${archName}-${platform}`;
    const archiveName = `${name}${suffix}`;

    return {
      name,
      archiveName,
      url: `https://github.com/bytecodealliance/${this.#tool}/releases/`
        + `download/v${version}/${archiveName}`
    };
  }

  /**
   * Makes the message for a platform which has no checksum here.
   *
   * @param {string} platform The platform, as Node names it.
   * @param {string} arch The architecture, likewise.
   * @returns {string} The message.
   */
  unsupportedMessage(platform, arch) {
    return `Cannot download \`${this.#tool}\` for ${platform}-${arch}: the `
      + `platform must be one of ${this.platforms.join(', ')}.`;
  }

  //
  // Static members
  //

  /**
   * @type {Readonly<Record<string, string>>} The architecture's name in the
   * names of the archives, by Node's name for it.
   */
  static #ARCH_NAMES = Object.freeze({ arm64: 'aarch64', x64: 'x86_64' });

  /**
   * @type {Readonly<Record<string, { prefix: string, suffix: string }>>} What
   * is before the version in the name of each tool's archives, and what is at
   * the end.
   */
  static #NAMES = Object.freeze({
    'wasm-tools': { prefix: 'wasm-tools-', suffix: '.tar.gz' },
    'wasmtime':   { prefix: 'wasmtime-v', suffix: '.tar.xz' }
  });

  /** @type {WasmToolsRelease} That of `wasm-tools`. */
  static WASM_TOOLS = new WasmToolsRelease('wasm-tools', '1.262.0', {
    'linux-arm64':
      '729dc47a114305ed60873ce6199d403eed1da89c3aa2367eef292da358b1e8d3',
    'linux-x64':
      '655b8df67d54c3ef9b52fc237c4e94bbfbb5f5f43825245cb0940a7002a9ed65'
  });

  /** @type {WasmToolsRelease} That of `wasmtime`. */
  static WASMTIME = new WasmToolsRelease('wasmtime', '51.0.2', {
    'linux-arm64':
      'fdf4d72d805860fe370c1f97d4ff92558525f817a58d0f0020add8479bc6f875',
    'linux-x64':
      'e612cc8230a5c48671944e35d5f49ebe485c4280ab5caed201ec52b6e5f6ebfe'
  });

  /** @type {ReadonlyArray<WasmToolsRelease>} Both. */
  static ALL =
    Object.freeze([WasmToolsRelease.WASM_TOOLS, WasmToolsRelease.WASMTIME]);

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
   * Gets the release of a tool.
   *
   * @param {string} tool The tool's name.
   * @returns {?WasmToolsRelease} The release, or `null` if there is no such
   *   tool here.
   */
  static ofTool(tool) {
    return WasmToolsRelease.ALL.find((r) => r.tool === tool) ?? null;
  }

  static {
    Object.freeze(this);
  }
}
