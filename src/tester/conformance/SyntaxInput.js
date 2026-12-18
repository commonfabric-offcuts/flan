/**
 * One file section of a case file, as a text in some syntax: where it is from,
 * its content, and, if the suite does not show it to be well-formed, why it is
 * left out of a check that every such text parses.
 */
export class SyntaxInput {
  /** @type {string} The path; see {@link SyntaxInput#path}. */
  #path;

  /** @type {Uint8Array} The content. */
  #bytes;

  /** @type {?string} Why it is skipped, or `null` if it is not. */
  #skipReason;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path.
   * @param {Uint8Array} bytes The content.
   * @param {?string} skipReason Why it is skipped, or `null` if it is not.
   */
  constructor(path, bytes, skipReason) {
    this.#path       = path;
    this.#bytes      = bytes;
    this.#skipReason = skipReason;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The content. */
  get bytes() {
    return this.#bytes;
  }

  /**
   * @returns {string} The section's name under its case file's path without
   * the `.txt`, as in `flan/vats/vats-calls/counter.flan`: where the file is
   * in a case directory, its own path.
   */
  get path() {
    return this.#path;
  }

  /**
   * @returns {?string} Why it is skipped, as a clause about it (`is a syntax
   * error ...`), or `null` if it is not, so must parse.
   */
  get skipReason() {
    return this.#skipReason;
  }

  static {
    Object.freeze(this);
  }
}
