/** One fenced code block of a Markdown file. */
export class FencedBlock {
  /** @type {number} The 1-based line of the opening fence. */
  #line;

  /** @type {string} The info string after the opening fence, trimmed. */
  #info;

  /**
   * @type {ReadonlyArray<string>} The content lines, less the opening
   * fence's indentation.
   */
  #lines;

  /**
   * @type {?string} The HTML comment on the nearest non-blank line before
   * the opening fence, without its `<!--` and `-->` and trimmed, or `null`
   * if that line is not such a comment.
   */
  #comment;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line of the opening fence.
   * @param {string} info The info string.
   * @param {Array<string>} lines The content lines.
   * @param {?string} comment The comment before the block, or `null`.
   */
  constructor(line, info, lines, comment) {
    this.#line    = line;
    this.#info    = info;
    this.#lines   = Object.freeze([...lines]);
    this.#comment = comment;
    Object.freeze(this);
  }

  /**
   * @returns {?string} The HTML comment just before the block (see the
   * field), or `null`.
   */
  get comment() {
    return this.#comment;
  }

  /** @returns {string} The info string. */
  get info() {
    return this.#info;
  }

  /** @returns {number} The line of the opening fence. */
  get line() {
    return this.#line;
  }

  /** @returns {ReadonlyArray<string>} The content lines. */
  get lines() {
    return this.#lines;
  }

  static {
    Object.freeze(this);
  }
}
