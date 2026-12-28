/**
 * A running count of lines and columns over text, as the manual's errors page
 * defines a location: a line break is a newline, a carriage return, or the pair
 * of them (counted once); a column counts code points, so a surrogate pair is
 * one column, and a mark (see `FlanText`) does not count as one; every other
 * character, tab included, is one column. An instance is mutable, and is fed
 * the text in order, in pieces of any size: a pair split between pieces counts
 * the same as a whole one.
 */
export class LineTally {
  /** @type {number} The 1-based line just past the text so far. */
  #line = 1;

  /** @type {number} The 1-based column just past the text so far. */
  #column = 1;

  /** @type {boolean} Whether the last character was a carriage return. */
  #afterCR = false;

  /**
   * @type {boolean} Whether a low surrogate, if it came next, would add no
   * column. That is so if the text so far ends with a high surrogate, which it
   * would pair with. It is so too if the text ends with a high surrogate and
   * then `U+FFFF`s: each has been counted as a column, and one of them would
   * then be a mark, which does not count as one.
   */
  #afterHighSurrogate = false;

  // @defaultConstructor

  //
  // Instance members
  //

  /** @returns {boolean} Whether the last character was a carriage return. */
  get afterCR() {
    return this.#afterCR;
  }

  /** @returns {number} The column just past the text so far. */
  get column() {
    return this.#column;
  }

  /** @returns {number} The line just past the text so far. */
  get line() {
    return this.#line;
  }

  /**
   * Counts a string. We find the line breaks with `indexOf()`, and count only
   * the text after the last of them for its column, since a line break resets
   * every column before it; of that, we look at only the text from its first
   * surrogate on character by character.
   *
   * @param {string} text The string.
   */
  add(text) {
    const end = text.length;

    if (end === 0) {
      return;
    }

    let line      = this.#line;
    let column    = this.#column;
    let afterHigh = this.#afterHighSurrogate;
    let lineStart = 0;

    // The newline of a CRLF pair is part of the line break already counted
    // at the carriage return, which ended the text counted before.
    if (this.#afterCR && (text.charCodeAt(0) === 0x0a)) {
      lineStart = 1;
    }

    // We walk the line breaks in order, holding the next newline and the next
    // carriage return, each found by a search of its own which resumes past
    // the last one taken, so that we search the text once for each. A
    // carriage return and a newline just after it are one break, which
    // takes both.
    let nextNewline = text.indexOf('\n', lineStart);
    let nextReturn  = text.indexOf('\r', lineStart);

    while ((nextNewline !== -1) || (nextReturn !== -1)) {
      line++;

      if ((nextReturn !== -1)
          && ((nextNewline === -1) || (nextReturn < nextNewline))) {
        lineStart = nextReturn + 1;

        if (nextNewline === lineStart) {
          lineStart++;
          nextNewline = text.indexOf('\n', lineStart);
        }

        nextReturn = text.indexOf('\r', lineStart);
      } else {
        lineStart   = nextNewline + 1;
        nextNewline = text.indexOf('\n', lineStart);
      }
    }

    if (line !== this.#line) {
      column    = 1;
      afterHigh = false;
    }

    // Every character before the first surrogate is a column of its own, so we
    // look at only the text from there on character by character, and at none
    // of a text with no surrogate at all.
    const regex = LineTally.#SURROGATE_REGEX;

    regex.lastIndex = lineStart;

    const plain = regex.test(text) ? (regex.lastIndex - 1) : end;

    if (plain > lineStart) {
      column += plain - lineStart;
      // A piece may begin with the `U+FFFF`s which follow a high surrogate.
      afterHigh &&= /^\uffff+$/.test(text.slice(lineStart, plain));
    }

    for (let i = plain; i < end; i++) {
      const c = text.charCodeAt(i);

      // Anything but the low half of a surrogate pair, whose column was
      // counted at the high half, or of one with a mark, which was counted as a
      // column itself.
      if (!(afterHigh && (c >= 0xdc00) && (c <= 0xdfff))) {
        column++;
      }

      afterHigh = ((c >= 0xd800) && (c <= 0xdbff))
        || (afterHigh && (c === 0xffff));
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

  static {
    Object.freeze(this);
  }
}
