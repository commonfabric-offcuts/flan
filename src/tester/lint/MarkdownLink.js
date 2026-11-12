/** One link in the prose of a Markdown file. */
export class MarkdownLink {
  /** @type {number} The 1-based line the destination starts on. */
  #line;

  /** @type {string} The destination, as written. */
  #destination;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line.
   * @param {string} destination The destination.
   */
  constructor(line, destination) {
    this.#line        = line;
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

  static {
    Object.freeze(this);
  }
}
