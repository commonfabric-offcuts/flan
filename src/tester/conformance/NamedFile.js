/**
 * One of a case's files: a named file the commands may read, given by a file
 * section of the case file or by another file in the case directory. Below, "a
 * file in the case directory" is one of the latter.
 */
export class NamedFile {
  /** @type {string} The name. */
  #name;

  /** @type {Uint8Array} The content. */
  #bytes;

  /**
   * @type {?{ start: number, end: number }} The file section's place in the
   * case file: the 0-based indices of its header and of the line after its
   * terminator. It is `null` for a file in the case directory.
   */
  #span;

  /**
   * @type {?string} The path of the file in the case directory, relative to
   * the conformance directory, or `null` for a file section.
   */
  #sourcePath;

  /**
   * Constructs an instance. Exactly one of the last two arguments is `null`.
   *
   * @param {string} name The name.
   * @param {Uint8Array} bytes The content.
   * @param {?{ start: number, end: number }} span The file section's place in
   *   the case file, as 0-based line indices, end exclusive, or `null` for a
   *   file in the case directory.
   * @param {?string} sourcePath The path of the file in the case directory, or
   *   `null` for a file section.
   */
  constructor(name, bytes, span, sourcePath) {
    this.#name       = name;
    this.#bytes      = bytes;
    this.#span       = (span === null) ? null : Object.freeze({ ...span });
    this.#sourcePath = sourcePath;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The content. */
  get bytes() {
    return this.#bytes;
  }

  /**
   * @returns {?number} The 1-based line of the file section's header, or
   * `null` for a file in the case directory.
   */
  get line() {
    return (this.#span === null) ? null : (this.#span.start + 1);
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

  /**
   * @returns {?{ start: number, end: number }} The file section's place in the
   * case file, from its header through its terminator, as 0-based line
   * indices, end exclusive, or `null` for a file in the case directory.
   */
  get span() {
    return this.#span;
  }

  static {
    Object.freeze(this);
  }
}
