/**
 * @typedef {{ offset: number, line: number, column: number }} PlaceCount
 * A place in a text, in UTF-16 code units, and its line and column.
 */

/**
 * What finds the lines and columns of places in a text, each place given as an
 * index in code points, as a span has it (see `SpanText`, which it is for). A
 * line break is a `\r\n`, or a lone `\r` or `\n`.
 *
 * It goes through the text only as far as the places which it is asked for, and
 * keeps the count at regular places on the way. So however many it is asked
 * for, it goes through the text about once. If it is asked for none, it does
 * not go through the text at all.
 */
export class LineLocator {
  /** @type {string} The text. */
  #text;

  /**
   * @type {Array<PlaceCount>} The counts at places after the start, as far as
   * it has gone: each is {@link #MARK_SPACING} code points past the one before,
   * and the first is that far past the start.
   */
  #marks = [];

  /**
   * Constructs an instance.
   *
   * @param {string} text The text.
   */
  constructor(text) {
    this.#text = text;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The text. */
  get text() {
    return this.#text;
  }

  /**
   * Gets the line and column of a code point, both 1-based, or those of the end
   * of the text for one past that.
   *
   * @param {number} index The index, in code points.
   * @returns {{ line: number, column: number }} The line and column.
   */
  positionOf(index) {
    // We count from the last mark at or before the place, making the marks
    // which are not there yet.
    const text    = this.#text;
    const marks   = this.#marks;
    const spacing = LineLocator.#MARK_SPACING;
    const count   = Math.min(Math.floor(index / spacing), marks.length);

    let { offset, line, column } =
      (count === 0) ? LineLocator.#START : marks[count - 1];
    let at = count * spacing;

    while ((at < index) && (offset < text.length)) {
      const code = /** @type {number} */ (text.codePointAt(offset));

      if ((code === 0x0a) && (text.charCodeAt(offset - 1) === 0x0d)) {
        // The second of a `\r\n`, which with the first is one line break.
      } else if ((code === 0x0a) || (code === 0x0d)) {
        line++;
        column = 1;
      } else {
        column++;
      }

      offset += (code > 0xffff) ? 2 : 1;
      at++;

      // This is past the last mark, since we would have started from a later
      // one.
      if ((at % spacing) === 0) {
        marks.push(Object.freeze({ offset, line, column }));
      }
    }

    return { line, column };
  }

  //
  // Static members
  //

  /** @type {number} How many code points each mark is past the one before. */
  static #MARK_SPACING = 4096;

  /** @type {PlaceCount} The count at the start of a text. */
  static #START = Object.freeze({ offset: 0, line: 1, column: 1 });

  static {
    Object.freeze(this);
  }
}
