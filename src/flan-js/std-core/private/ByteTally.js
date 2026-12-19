import { LineTally } from '@this/util';

/**
 * A running count of lines and columns over bytes, for an input stream's
 * locations: the count a syntax error's location makes of text (see the
 * manual's errors page), made of the bytes that carry it as UTF-8, so that it
 * also counts bytes which are not text. A line break is the byte of a newline
 * (`0x0a`) or of a carriage return (`0x0d`), or the pair of them (counted
 * once, even when two reads split it); a column is any byte but a UTF-8
 * continuation byte (`0x80` through `0xbf`), so a character counts once in
 * well-formed UTF-8. An instance is mutable, and is fed raw bytes
 * ({@link #add}) or already-decoded well-formed UTF-16 text
 * ({@link #addText}), in order, in pieces of any size.
 */
export class ByteTally {
  /** @type {number} The 1-based line just past the input so far. */
  #line = 1;

  /** @type {number} The 1-based column just past the input so far. */
  #column = 1;

  /**
   * @type {boolean} Whether the last byte or character was a carriage return.
   */
  #afterCR = false;

  // @defaultConstructor

  /**
   * @returns {{ line: number, column: number, afterCR: boolean }} The point
   * just past the input so far, as a parser's `origin` read option takes it:
   * the line and column, and whether the last byte or character was a carriage
   * return.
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
   * {@link #add} would count those bytes, delegating to {@link LineTally}.
   *
   * @param {string} text The text, well-formed UTF-16 (every surrogate is part
   *   of a pair).
   */
  addText(text) {
    const tally = LineTally.startingAt(this.origin);

    tally.add(text);

    const line    = tally.line;
    const column  = tally.column;
    const afterCR = tally.afterCR;

    this.#line    = line;
    this.#column  = column;
    this.#afterCR = afterCR;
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

  static {
    Object.freeze(this);
  }
}
