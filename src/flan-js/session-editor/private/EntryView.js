import { EntryLayout } from '#p/EntryLayout';

/** @typedef {import('#p/EntryLayout').EntryRow} EntryRow */

/**
 * The drawing of an entry which is being edited, on a terminal's main screen,
 * from the row which the cursor is on when it is first drawn.
 *
 * Every drawing is of the whole entry as it is, so that what the screen shows
 * never depends on how the entry came to be so. It is never of more rows than
 * the screen has, since a row which has scrolled off the top can be neither
 * reached nor taken back: of a taller entry, it is of the rows around the
 * cursor, until {@link #finish} writes all of it, once.
 *
 * An instance is stateful, holding what it last drew.
 */
export class EntryView {
  /** @type {(text: string) => void} Writes to the terminal. */
  #write;

  /** @type {() => { columns: number, rows: number }} Gets the screen's size. */
  #sizeOf;

  /** @type {number} The number of columns when it was last drawn. */
  #columns = 0;

  /** @type {?EntryLayout} The layout last drawn, or `null` for none. */
  #layout = null;

  /** @type {number} The index of the first row of the layout on the screen. */
  #top = 0;

  /** @type {Array<EntryRow>} The rows on the screen. */
  #shown = [];

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} write Function that writes to the terminal.
   * @param {() => { columns: number, rows: number }} sizeOf Function that gets
   *   the screen's size.
   */
  constructor(write, sizeOf) {
    this.#write  = write;
    this.#sizeOf = sizeOf;
  }

  //
  // Instance members
  //

  /**
   * Clears the screen, so that the next drawing is at the top of it.
   */
  clearScreen() {
    this.#write('\x1b[H\x1b[2J');
    this.#forget();
  }

  /**
   * Draws an entry, in place of what was last drawn.
   *
   * @param {string} text The entry's text.
   * @param {number} cursor The index in it which the cursor is before.
   */
  draw(text, cursor) {
    const { columns, rows: height } = this.#sizeOf();

    if ((this.#layout !== null) && (columns !== this.#columns)) {
      this.#followResize(columns);
    }

    const layout = new EntryLayout(text, cursor, columns);
    const top    = this.#topFor(layout, height);
    const shown  = layout.rows.slice(top, top + height);
    const added  = this.#addedBy(layout, top, shown);

    if (added !== null) {
      this.#write(added);
    } else {
      this.#write(this.#toTop() + EntryView.#textOf(shown, columns)
        + EntryView.#toCursor(layout, top, shown, columns));
    }

    this.#layout  = layout;
    this.#columns = columns;
    this.#top     = top;
    this.#shown   = shown;
  }

  /**
   * Leaves the whole entry on the screen, with the terminal's cursor at the
   * start of the row below it.
   */
  finish() {
    const layout = this.#layout;

    if (layout === null) {
      return;
    }

    const { rows, cursor } = layout;
    const last             = rows[rows.length - 1];

    if (this.#shown.length < rows.length) {
      this.#write(this.#toTop() + EntryView.#textOf(rows, this.#columns));
    } else if (cursor.row < (rows.length - 1)) {
      this.#write(`\x1b[${rows.length - 1 - cursor.row}B`);
    }

    // A row which is there only for the cursor is the row below already.
    this.#write((last.width === 0) ? '\r' : '\r\n');
    this.#forget();
  }

  /**
   * Gets what to write to go from what is on the screen to another layout where
   * that only adds text at the end of the entry, which leaves the rest of the
   * screen untouched.
   *
   * @param {EntryLayout} layout The layout to go to.
   * @param {number} top The index of its first row to show.
   * @param {Array<EntryRow>} shown The rows to show.
   * @returns {?string} The text, or `null` for any other change.
   */
  #addedBy(layout, top, shown) {
    const from = this.#layout;
    const last = shown.length - 1;

    if ((from === null) || (top !== this.#top)
        || (last !== (this.#shown.length - 1))
        || (layout.rows.length !== from.rows.length)
        || !EntryView.#isAtEnd(from) || !EntryView.#isAtEnd(layout)
        || !shown.every(({ text }, i) =>
          (i === last) || (text === this.#shown[i].text))) {
      return null;
    }

    const before = this.#shown[last].text;
    const after  = shown[last].text;

    // Text of other than printable ASCII may join the character before it.
    return (after.startsWith(before)
        && EntryView.#PRINTABLE_ASCII_REGEX.test(after.slice(before.length)))
      ? after.slice(before.length)
      : null;
  }

  /**
   * Accounts for a change of the screen's width since the last drawing. A
   * terminal lays its lines out again at the new width, which we take it to
   * have done as we would have. Where that is not all of the entry, we cannot
   * tell what is where, so we start again on a clear screen.
   *
   * @param {number} columns The number of columns there are now.
   */
  #followResize(columns) {
    const { rows, cursor } = /** @type {EntryLayout} */ (this.#layout);

    if (this.#shown.length < rows.length) {
      this.clearScreen();
      return;
    }

    // The width of the cursor's line before it, and the rows of the lines above
    // it, at the new width.
    let above = 0;
    let width = 0;

    for (const [i, row] of rows.entries()) {
      if (i === cursor.row) {
        width += cursor.column;
        break;
      }

      width += row.width;

      if (!row.goesOn) {
        above += Math.max(Math.ceil(width / columns), 1);
        width  = 0;
      }
    }

    above += Math.floor(width / columns);
    this.#write(`${EntryView.#moveUp(above)}\r\x1b[J`);
    this.#forget();
  }

  /**
   * Forgets what is on the screen, so that the next drawing is from the row
   * which the terminal's cursor is on.
   */
  #forget() {
    this.#layout = null;
    this.#shown  = [];
    this.#top    = 0;
  }

  /**
   * Gets the index of the first row to show of a layout: that of the last
   * drawing, or the nearest one which shows the cursor's row and leaves no row
   * of the screen unused.
   *
   * @param {EntryLayout} layout The layout.
   * @param {number} height The number of rows of the screen.
   * @returns {number} The index.
   */
  #topFor(layout, height) {
    const { rows, cursor } = layout;
    const lowest           = Math.max(rows.length - height, 0);

    return Math.min(
      Math.max(this.#top, cursor.row - height + 1),
      cursor.row, lowest);
  }

  /**
   * Gets what takes the terminal's cursor to the start of what was last drawn,
   * and clears that.
   *
   * @returns {string} The text to write.
   */
  #toTop() {
    const up = (this.#layout === null)
      ? 0
      : (this.#layout.cursor.row - this.#top);

    return `${EntryView.#moveUp(up)}\r\x1b[J`;
  }

  //
  // Static members
  //

  /** @type {RegExp} Matches a text all of printable ASCII. */
  static #PRINTABLE_ASCII_REGEX = /^[ -~]*$/;

  /**
   * Indicates whether a layout's cursor is at the end of the entry.
   *
   * @param {EntryLayout} layout The layout.
   * @returns {boolean} `true` iff it is.
   */
  static #isAtEnd({ rows, cursor }) {
    const last = rows.length - 1;

    return (cursor.row === last) && (cursor.column === rows[last].width);
  }

  /**
   * Gets what moves the terminal's cursor up.
   *
   * @param {number} count The number of rows.
   * @returns {string} The text to write.
   */
  static #moveUp(count) {
    return (count === 0) ? '' : `\x1b[${count}A`;
  }

  /**
   * Gets what draws some rows. A line which goes on in the next row is written
   * with no break where it fills its row, so that the terminal knows it for one
   * line (to copy it, say).
   *
   * @param {Array<EntryRow>} rows The rows.
   * @param {number} columns The number of columns of the screen.
   * @returns {string} The text to write.
   */
  static #textOf(rows, columns) {
    let result = '';

    for (const [i, { text, width, goesOn }] of rows.entries()) {
      result += text;

      // A row which a line goes on in may be empty, for the cursor alone, and
      // then nothing written would take the terminal to it.
      if ((i < (rows.length - 1))
          && !(goesOn && (width === columns) && (rows[i + 1].width !== 0))) {
        result += '\r\n';
      }
    }

    return result;
  }

  /**
   * Gets what takes the terminal's cursor from the end of what is drawn to
   * where a layout has the cursor.
   *
   * @param {EntryLayout} layout The layout.
   * @param {number} top The index of the first row drawn.
   * @param {Array<EntryRow>} shown The rows drawn.
   * @param {number} columns The number of columns of the screen.
   * @returns {string} The text to write.
   */
  static #toCursor(layout, top, shown, columns) {
    if (EntryView.#isAtEnd(layout)) {
      return '';
    }

    const { row, column } = layout.cursor;
    const right           = Math.min(column, columns - 1);

    return `${EntryView.#moveUp(top + shown.length - 1 - row)}\r`
      + ((right === 0) ? '' : `\x1b[${right}C`);
  }

  static {
    Object.freeze(this);
  }
}
