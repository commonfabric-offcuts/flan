/** One link in the prose of a Markdown file. */
export class MarkdownLink {
  /** @type {number} The 1-based line the destination starts on. */
  #line;

  /** @type {number} The offset of the destination in the file's text. */
  #offset;

  /** @type {string} The destination, as written. */
  #destination;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line.
   * @param {number} offset The destination's offset in the file's text.
   * @param {string} destination The destination.
   */
  constructor(line, offset, destination) {
    this.#line        = line;
    this.#offset      = offset;
    this.#destination = destination;
    Object.freeze(this);
  }

  /** @returns {string} The destination, as written. */
  get destination() {
    return this.#destination;
  }

  /** @returns {number} The line the destination starts on. */
  get line() {
    return this.#line;
  }

  /** @returns {number} The destination's offset in the file's text. */
  get offset() {
    return this.#offset;
  }

  static {
    Object.freeze(this);
  }
}
