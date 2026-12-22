import { EntryCells } from '#p/EntryCells';

/**
 * @typedef {{ text: string, width: number, goesOn: boolean }} EntryRow A row of
 *   the screen: what is drawn in it, the width of that in columns, and whether
 *   its line goes on in the next row.
 */

/**
 * How an entry which is being edited is laid out on a screen of some width:
 * its rows, each line beginning with its prompt, and where the cursor is among
 * them. A line which is too wide goes on in the next row, as a terminal has it
 * when it is written without a break.
 */
export class EntryLayout {
  /** @type {number} The number of columns. */
  #columns;

  /** @type {Array<EntryRow>} The rows. */
  #rows = [];

  /** @type {{ row: number, column: number }} Where the cursor is. */
  #cursor = { row: 0, column: 0 };

  /**
   * Constructs an instance.
   *
   * @param {string} text The entry's text.
   * @param {number} cursor The index in it which the cursor is before.
   * @param {number} columns The number of columns of the screen.
   */
  constructor(text, cursor, columns) {
    // Room for a prompt and a wide character, whatever a terminal reports.
    this.#columns = Math.max(columns, EntryLayout.#MIN_COLUMNS);

    let start = 0;

    for (const line of text.split('\n')) {
      this.#addLine(line, (start === 0) ? '> ' : '| ', cursor - start);
      start += line.length + 1;
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {{ row: number, column: number }} Where the cursor is. */
  get cursor() {
    return this.#cursor;
  }

  /** @returns {Array<EntryRow>} The rows, one or more. */
  get rows() {
    return this.#rows;
  }

  /**
   * Adds the rows of a line, and finds the cursor if it is there.
   *
   * @param {string} line The line.
   * @param {string} prompt What it begins with.
   * @param {number} cursor The index in the line which the cursor is before,
   *   if it is in range.
   */
  #addLine(line, prompt, cursor) {
    const columns = this.#columns;
    let   row     = { text: prompt, width: prompt.length, goesOn: false };
    let   at      = 0;

    const startRow = () => {
      row.goesOn = true;
      this.#rows.push(row);
      row = { text: '', width: 0, goesOn: false };
    };

    const markCursor = () => {
      this.#cursor = { row: this.#rows.length, column: row.width };
    };

    for (const cell of EntryCells.of(line)) {
      const isTab = (cell.text === '\t');

      if ((row.width + (isTab ? 1 : cell.width)) > columns) {
        startRow();
      }

      if (at === cursor) {
        markCursor();
      }

      const { shown, width } = isTab
        ? EntryCells.tabAt(row.width, columns)
        : cell;

      row.text  += shown;
      row.width += width;

      // A cursor within the cell, after an insertion which made one of what
      // was two, is shown after it.
      if ((cursor > at) && (cursor < (at + cell.text.length))) {
        markCursor();
      }

      at += cell.text.length;
    }

    if (at === cursor) {
      if (row.width === columns) {
        // A terminal has no column after the last one, so the cursor is where
        // the next character would go.
        startRow();
      }

      markCursor();
    }

    this.#rows.push(row);
  }

  //
  // Static members
  //

  /** @type {number} The fewest columns laid out for. */
  static #MIN_COLUMNS = 4;

  static {
    Object.freeze(this);
  }
}
