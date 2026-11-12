/** One file section of a case file: a named file the commands may read. */
export class FileSection {
  /** @type {string} The name. */
  #name;

  /** @type {number} The 1-based line of the section's header. */
  #line;

  /** @type {Uint8Array} The content. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {number} line The line of the header.
   * @param {Uint8Array} bytes The content.
   */
  constructor(name, line, bytes) {
    this.#name  = name;
    this.#line  = line;
    this.#bytes = bytes;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The content. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {number} The line of the header. */
  get line() {
    return this.#line;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  static {
    Object.freeze(this);
  }
}
