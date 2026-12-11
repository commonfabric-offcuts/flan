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

  //
  // Instance members
  //

  /** @returns {number} The column just past the text so far. */
  get column() {
    return this.#column;
  }

  /** @returns {number} The line just past the text so far. */
  get line() {
    return this.#line;
  }

  /**
   * Counts part of a string. We find the line breaks with `indexOf()`, and
   * count only the text after the last of them for its column, since a line
   * break resets every column before it; of that, we look at only the text from
   * its first surrogate on character by character.
   *
   * @param {string} text The string.
   * @param {number} start Index of the first character to count.
   * @param {number} end Index just past the last character to count.
   */
  add(text, start, end) {
    if (start >= end) {
      return;
    }

    let line      = this.#line;
    let column    = this.#column;
    let afterHigh = this.#afterHighSurrogate;
    let lineStart = start;

    // The newline of a CRLF pair is part of the line break already counted
    // at the carriage return, which ended the text counted before.
    if (this.#afterCR && (text.charCodeAt(start) === 0x0a)) {
      lineStart++;
    }

    let nextNewline = LineTally.#indexOf(text, '\n', lineStart, end);
    let nextReturn  = LineTally.#indexOf(text, '\r', lineStart, end);

    for (;;) {
      const at = Math.min(nextNewline, nextReturn);

      if (at >= end) {
        break;
      }

      line++;
      column    = 1;
      afterHigh = false;
      lineStart = at + 1;

      if ((at === nextReturn) && (lineStart < end)
          && (text.charCodeAt(lineStart) === 0x0a)) {
        lineStart++;
      }

      // We search again for a kind of break only once `lineStart` has passed
      // the last one found, so that we search the text once for each kind of
      // break.
      if (nextNewline < lineStart) {
        nextNewline = LineTally.#indexOf(text, '\n', lineStart, end);
      }

      if (nextReturn < lineStart) {
        nextReturn = LineTally.#indexOf(text, '\r', lineStart, end);
      }
    }

    // Every character before the first surrogate is a column of its own, so we
    // look at only the text from there on character by character, and at none
    // of a text with no surrogate at all. The search is of a slice, so that it
    // stops at `end` (see `#indexOf()`).
    const regex = LineTally.#SURROGATE_REGEX;

    regex.lastIndex = 0;

    const plain = regex.test(text.slice(lineStart, end))
      ? (lineStart + regex.lastIndex - 1)
      : end;

    if (plain > lineStart) {
      column    += plain - lineStart;
      afterHigh  = false;
    }

    for (let i = plain; i < end; i++) {
      const c = text.charCodeAt(i);

      // Anything but the low half of a surrogate pair, whose column was
      // counted at the high half.
      if (!(afterHigh && (c >= 0xdc00) && (c <= 0xdfff))) {
        column++;
      }

      afterHigh = (c >= 0xd800) && (c <= 0xdbff);
    }

    this.#line               = line;
    this.#column             = column;
    this.#afterCR            = (text.charCodeAt(end - 1) === 0x0d);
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

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a surrogate, either half. */
  static #SURROGATE_REGEX = /[\ud800-\udfff]/g;

  /**
   * Makes an instance which starts at a given point rather than at the start
   * of a text: for a text which continues a longer one, so that its line and
   * column count on from where that one's last character left them.
   *
   * @param {{ line: number, column: number, afterCR: boolean }} origin The
   *   line and column of the text's first character, and whether the
   *   character before it was a carriage return (so that a newline first in
   *   the text completes that line break, and counts as none).
   * @returns {LineTally} The instance.
   */
  static startingAt(origin) {
    const result = new LineTally();

    result.#line    = origin.line;
    result.#column  = origin.column;
    result.#afterCR = origin.afterCR;

    return result;
  }

  /**
   * Finds a character in part of a string. The search is of a slice, so that
   * it stops at `end`: counting a short piece of a long text must not look at
   * the rest of the text, or counting a text piece by piece would take time
   * quadratic in its length.
   *
   * @param {string} text The string.
   * @param {string} char The character.
   * @param {number} from The position to search from.
   * @param {number} end The position to search up to, exclusive.
   * @returns {number} The index of the character, or `Infinity` if the
   *   string has none from `from` up to `end`.
   */
  static #indexOf(text, char, from, end) {
    const result = text.slice(from, end).indexOf(char);

    return (result === -1) ? Infinity : (from + result);
  }

  static {
    Object.freeze(this);
  }
}
