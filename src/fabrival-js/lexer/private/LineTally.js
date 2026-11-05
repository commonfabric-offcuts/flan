/**
 * A running count of lines and columns over text, as the manual's errors
 * page defines a location: a line break is a newline, a carriage return, or
 * the pair of them (counted once); a column counts code points, so a
 * surrogate pair is one column; every other character, tab included, is one
 * column. An instance is mutable, and is fed the text in order, in pieces of
 * any size: a pair split between pieces counts the same as a whole one.
 */
export class LineTally {
  /** @type {number} The 1-based line just past the text so far. */
  #line = 1;

  /** @type {number} The 1-based column just past the text so far. */
  #column = 1;

  /** @type {boolean} Whether the last character was a carriage return. */
  #afterCR = false;

  /** @type {boolean} Whether the last character was a high surrogate. */
  #afterHighSurrogate = false;

  // @defaultConstructor

  /** @returns {number} The column just past the text so far. */
  get column() {
    return this.#column;
  }

  /** @returns {number} The line just past the text so far. */
  get line() {
    return this.#line;
  }

  /**
   * Counts part of a string.
   *
   * @param {string} text The string.
   * @param {number} start Index of the first character to count.
   * @param {number} end Index just past the last character to count.
   */
  add(text, start, end) {
    let line      = this.#line;
    let column    = this.#column;
    let afterCR   = this.#afterCR;
    let afterHigh = this.#afterHighSurrogate;

    for (let i = start; i < end; i++) {
      const c = text.charCodeAt(i);

      if (c === 0x0d) {
        line++;
        column = 1;
      } else if (c === 0x0a) {
        // The newline of a CRLF pair is part of the line break already
        // counted at the carriage return.
        if (!afterCR) {
          line++;
          column = 1;
        }
      } else if (!(afterHigh && (c >= 0xdc00) && (c <= 0xdfff))) {
        // Anything but the low half of a surrogate pair, whose column was
        // counted at the high half.
        column++;
      }

      afterCR   = (c === 0x0d);
      afterHigh = (c >= 0xd800) && (c <= 0xdbff);
    }

    this.#line               = line;
    this.#column             = column;
    this.#afterCR            = afterCR;
    this.#afterHighSurrogate = afterHigh;
  }

  /**
   * Makes a copy, to count on from here without disturbing this one.
   *
   * @returns {LineTally} The copy.
   */
  copy() {
    const result = new LineTally();

    result.#line               = this.#line;
    result.#column             = this.#column;
    result.#afterCR            = this.#afterCR;
    result.#afterHighSurrogate = this.#afterHighSurrogate;

    return result;
  }

  static {
    Object.freeze(this);
  }
}
