/**
 * One of a case's files: a named file the commands may read, given by a file
 * section of the case file or by a file in the case directory.
 */
export class FileSection {
  /** @type {string} The name. */
  #name;

  /**
   * @type {?number} The 1-based line of the file section's header, or `null`
   * for a file in the case directory.
   */
  #line;

  /** @type {Uint8Array} The content. */
  #bytes;

  /**
   * @type {?string} The path of the file in the case directory, relative to
   * the conformance directory, or `null` for a file section.
   */
  #sourcePath;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {?number} line The line of the header, or `null` for a file in the
   *   case directory.
   * @param {Uint8Array} bytes The content.
   * @param {?string} [sourcePath] The path of the file in the case directory,
   *   or `null` for a file section.
   */
  constructor(name, line, bytes, sourcePath = null) {
    this.#name       = name;
    this.#line       = line;
    this.#bytes      = bytes;
    this.#sourcePath = sourcePath;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The content. */
  get bytes() {
    return this.#bytes;
  }

  /**
   * @returns {?number} The line of the file section's header, or `null` for a
   * file in the case directory.
   */
  get line() {
    return this.#line;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {?string} The path of the file in the case directory, relative to
   * the conformance directory, or `null` for a file section.
   */
  get sourcePath() {
    return this.#sourcePath;
  }

  static {
    Object.freeze(this);
  }
}
