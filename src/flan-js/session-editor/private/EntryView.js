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
   * @type {boolean} Whether the next drawing goes over an earlier one, of which
   * we do not know the number of rows.
   */
  #isOver = false;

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
      const leavesRows = this.#isOver || (shown.length < this.#shown.length);

      this.#write(this.#toTop() + EntryView.#textOf(shown, columns)
        + (leavesRows ? EntryView.#CLEAR_BELOW : '')
        + EntryView.#toCursor(layout, top, shown, columns, leavesRows));
    }

    this.#isOver  = false;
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
   * Accounts for a change of the screen's width since the last drawing, by
   * going to the start of that, for the next drawing to be over it. A terminal
   * lays its lines out again at the new width, which we take it to have done as
   * we would.
   *
   * @param {number} columns The number of columns there are now.
   */
  #followResize(columns) {
    const { cursor } = /** @type {EntryLayout} */ (this.#layout);

    // How many rows there are now above the cursor's: those of each line above
    // it, and those of its own line before it.
    let above = 0;
    let width = 0;

    for (const row of this.#shown.slice(0, cursor.row - this.#top)) {
      width += row.width;

      if (!row.goesOn) {
        above += Math.max(Math.ceil(width / columns), 1);
        width  = 0;
      }
    }

    above += Math.floor((width + cursor.column) / columns);

    this.#write(EntryView.#moveUp(above));
    this.#layout = null;
    this.#shown  = [];
    this.#isOver = true;
  }

  /**
   * Forgets what is on the screen, so that the next drawing is from the row
   * which the terminal's cursor is on.
   */
  #forget() {
    this.#isOver = false;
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
   * Gets what takes the terminal's cursor to the start of what was last drawn.
   *
   * @returns {string} The text to write.
   */
  #toTop() {
    const up = (this.#layout === null)
      ? 0
      : (this.#layout.cursor.row - this.#top);

    return `${EntryView.#moveUp(up)}\r`;
  }

  //
  // Static members
  //

  /**
   * @type {string} What clears the rows below the one which the terminal's
   * cursor is on, where there are some, and leaves it on that row.
   */
  static #CLEAR_BELOW = '\r\n\x1b[J\x1b[A';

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
   * Gets what draws some rows, over what is there. Where a line fills its row
   * and goes on in the next one, we write no line break, so that the terminal
   * treats the two rows as one line (when the user copies it, say).
   *
   * We clear what is left of each row after writing it, and not all of the rows
   * before, since a terminal may take a clear from the top of its screen to
   * mean that what is there is to scroll off, as `tmux` does.
   *
   * @param {Array<EntryRow>} rows The rows.
   * @param {number} columns The number of columns of the screen.
   * @returns {string} The text to write.
   */
  static #textOf(rows, columns) {
    let result = '';

    for (const [i, { text, width, goesOn }] of rows.entries()) {
      // Not so of a full row, where the terminal's cursor is on the last
      // character, which would be cleared.
      result += (width < columns) ? `${text}\x1b[K` : text;

      // The row in which a line goes on may be empty, with only the cursor in
      // it. Then we write a line break, since no text would take the terminal
      // to that row.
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
   * @param {boolean} isMoved Whether the terminal's cursor has left the end of
   *   the last row for another column of it.
   * @returns {string} The text to write.
   */
  static #toCursor(layout, top, shown, columns, isMoved) {
    if (EntryView.#isAtEnd(layout) && !isMoved) {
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
