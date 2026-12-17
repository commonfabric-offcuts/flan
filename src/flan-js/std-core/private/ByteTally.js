/**
 * A running count of lines and columns over bytes, for an input stream's
 * locations: the count a syntax error's location makes of text (see the
 * manual's errors page), made of the bytes that carry it as UTF-8, so that it
 * also counts bytes which are not text. A line break is the byte of a newline
 * (`0x0a`) or of a carriage return (`0x0d`), or the pair of them (counted
 * once, even when two reads split it); a column is any byte but a UTF-8
 * continuation byte (`0x80` through `0xbf`), so a character counts once in
 * well-formed UTF-8. An instance is mutable, and is fed the bytes in order, in
 * pieces of any size.
 */
export class ByteTally {
  /** @type {number} The 1-based line just past the bytes so far. */
  #line = 1;

  /** @type {number} The 1-based column just past the bytes so far. */
  #column = 1;

  /** @type {boolean} Whether the last byte was a carriage return. */
  #afterCR = false;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {{ line: number, column: number, afterCR: boolean }} The point
   * just past the bytes so far, as a parser's `origin` read option takes it:
   * the line and column, and whether the last byte was a carriage return.
   */
  get origin() {
    return { line: this.#line, column: this.#column, afterCR: this.#afterCR };
  }

  /**
   * Counts some bytes. The line breaks are found with the bytes' own
   * search (each kind of break searched for once), and only the bytes after
   * the last break, which set the column, are looked at one by one.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} start Index of the first byte to count.
   * @param {number} end Index just past the last byte to count.
   */
  add(bytes, start, end) {
    if (start >= end) {
      return;
    }

    const view      = bytes.subarray(start, end);
    const length    = view.length;
    let   line      = this.#line;
    let   lastBreak = -1;
    let   nextLf    = view.indexOf(0x0a);
    let   nextCr    = view.indexOf(0x0d);

    while ((nextLf !== -1) || (nextCr !== -1)) {
      const at = ((nextCr !== -1) && ((nextLf === -1) || (nextCr < nextLf)))
        ? nextCr
        : nextLf;

      if (at === nextCr) {
        line++;
        nextCr = view.indexOf(0x0d, at + 1);
      } else {
        // The newline of a pair belongs to the break counted at its carriage
        // return.
        const afterCR = (at === 0) ? this.#afterCR : (view[at - 1] === 0x0d);

        if (!afterCR) {
          line++;
        }

        nextLf = view.indexOf(0x0a, at + 1);
      }

      lastBreak = at;
    }

    // A column counts characters: each byte which does not continue one.
    let column = (lastBreak === -1) ? this.#column : 1;

    for (let i = lastBreak + 1; i < length; i++) {
      if ((view[i] & 0xc0) !== 0x80) {
        column++;
      }
    }

    this.#line    = line;
    this.#column  = column;
    this.#afterCR = (view[length - 1] === 0x0d);
  }

  /**
   * Counts well-formed UTF-16 text whose bytes were well-formed UTF-8, as
   * {@link #add} would count those bytes: a line break is `\n`, `\r`, or the
   * pair `\r\n`, and a column is a code point (so a surrogate pair counts
   * once).
   *
   * @param {string} text The text, well-formed UTF-16 (every surrogate is part
   *   of a pair, and neither `start` nor `end` splits a pair).
   * @param {number} [start] Index of the first code unit to count. Default `0`.
   * @param {number} [end] Index just past the last code unit to count. Default
   *   `text.length`.
   */
  addText(text, start = 0, end = text.length) {
    if (start >= end) {
      return;
    }

    let line      = this.#line;
    let column    = this.#column;
    let lineStart = start;

    // The newline of a CRLF pair belongs to the break counted at its carriage
    // return, which ended the input counted before.
    if (this.#afterCR && (text.charCodeAt(start) === 0x0a)) {
      lineStart++;
    }

    let nextLf = ByteTally.#indexOfChar(text, '\n', lineStart, end);
    let nextCr = ByteTally.#indexOfChar(text, '\r', lineStart, end);

    for (;;) {
      const at = Math.min(nextLf, nextCr);

      if (at >= end) {
        break;
      }

      line++;
      column    = 1;
      lineStart = at + 1;

      if ((at === nextCr) && (lineStart < end)
          && (text.charCodeAt(lineStart) === 0x0a)) {
        lineStart++;
      }

      if (nextLf < lineStart) {
        nextLf = ByteTally.#indexOfChar(text, '\n', lineStart, end);
      }

      if (nextCr < lineStart) {
        nextCr = ByteTally.#indexOfChar(text, '\r', lineStart, end);
      }
    }

    if (lineStart < end) {
      // Every surrogate in well-formed UTF-16 is part of a pair, which is two
      // code units and one column; subtract one for each high surrogate.
      const tail  = ((lineStart === 0) && (end === text.length))
        ? text
        : text.slice(lineStart, end);
      const highs = ByteTally.#HIGH_SURROGATE_REGEX;

      column += tail.length;

      for (highs.lastIndex = 0; highs.test(tail); column--) {
        // The test is the work.
      }
    }

    this.#line    = line;
    this.#column  = column;
    this.#afterCR = (text.charCodeAt(end - 1) === 0x0d);
  }

  /**
   * Makes a copy, to count on from here without disturbing this one.
   *
   * @returns {ByteTally} The copy.
   */
  copy() {
    const result = new ByteTally();

    result.#line    = this.#line;
    result.#column  = this.#column;
    result.#afterCR = this.#afterCR;

    return result;
  }

  //
  // Static members
  //

  /** @type {RegExp} Global matcher for a high surrogate. */
  static #HIGH_SURROGATE_REGEX = /[\ud800-\udbff]/g;

  /**
   * Finds a character in part of a string, stopping at `end`.
   *
   * @param {string} text The string.
   * @param {string} char The character.
   * @param {number} from Index to search from.
   * @param {number} end Index to search up to, exclusive.
   * @returns {number} The index of the character, or `Infinity` if none lies
   *   before `end`.
   */
  static #indexOfChar(text, char, from, end) {
    if (end === text.length) {
      const at = text.indexOf(char, from);

      return (at === -1) ? Infinity : at;
    }

    const at = text.slice(from, end).indexOf(char);

    return (at === -1) ? Infinity : (from + at);
  }

  static {
    Object.freeze(this);
  }
}
