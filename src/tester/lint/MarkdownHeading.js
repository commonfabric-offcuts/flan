/** One heading of a Markdown file. */
export class MarkdownHeading {
  /** @type {number} The level, from 1. */
  #level;

  /** @type {string} The text, as written in Markdown. */
  #text;

  /** @type {string} The anchor, as GitHub makes it. */
  #anchor;

  /**
   * Constructs an instance.
   *
   * @param {number} level The level.
   * @param {string} text The text.
   * @param {string} anchor The anchor.
   */
  constructor(level, text, anchor) {
    this.#level  = level;
    this.#text   = text;
    this.#anchor = anchor;
    Object.freeze(this);
  }

  /** @returns {string} The anchor, as GitHub makes it. */
  get anchor() {
    return this.#anchor;
  }

  /** @returns {number} The level, from 1. */
  get level() {
    return this.#level;
  }

  /** @returns {string} The text, as written in Markdown. */
  get text() {
    return this.#text;
  }

  static {
    Object.freeze(this);
  }
}
