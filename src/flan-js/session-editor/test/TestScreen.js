import { TextWidth } from '@this/text-width';

/**
 * A model of a terminal's screen, which takes what is written to it as a
 * terminal does, as far as an entry's drawing uses: printing, with the wrap at
 * the right edge put off until the next character; carriage return and line
 * feed; scrolling; and the control sequences which move the cursor up, down,
 * and right, take it to the top left, and erase to the end of the row, to the
 * end of the screen, or all of the screen. As in `tmux`, what is erased by the
 * second of those from the top left scrolls off the top instead. It can also
 * change its width, though not where it holds wide clusters. Anything else is
 * an error, and so is printing part of a cluster after the rest of it.
 */
export class TestScreen {
  /** @type {number} The number of columns. */
  #columns;

  /** @type {number} The number of rows. */
  #rows;

  /**
   * @type {Array<Array<string>>} The rows, those which have scrolled off the
   * top included: for each column, the cluster there, or empty for the second
   * column of a wide one.
   */
  #lines;

  /**
   * @type {Set<Array<string>>} The rows of {@link #lines} whose line goes on in
   * the next row.
   */
  #wrapped = new Set();

  /** @type {number} The cursor's row on the screen. */
  #row = 0;

  /**
   * @type {number} The cursor's column, or the number of columns for a wrap put
   * off.
   */
  #column = 0;

  /**
   * Constructs an instance.
   *
   * @param {number} columns The number of columns.
   * @param {number} rows The number of rows.
   */
  constructor(columns, rows) {
    this.#columns = columns;
    this.#rows    = rows;
    this.#lines   = Array.from({ length: rows }, () => this.#blankLine());
  }

  /**
   * @returns {string} The rows, with `▏` where the cursor is, and without the
   *   blank ones at the end.
   */
  get shown() {
    const cursorLine = this.#lines.length - this.#rows + this.#row;

    return this.#lines
      .map((line, i) => (i === cursorLine)
        ? `${line.slice(0, this.#column).join('')}▏${
          line.slice(this.#column).join('')}`
        : line.join(''))
      .map((line) => line.trimEnd())
      .join('\n')
      .trimEnd();
  }

  /** @returns {{ columns: number, rows: number }} The size. */
  get size() {
    return { columns: this.#columns, rows: this.#rows };
  }

  /**
   * Changes the number of columns, and lays each line out again, as most
   * terminals do.
   *
   * @param {number} columns The number of columns.
   */
  resize(columns) {
    const old        = this.#lines;
    const cursorLine = old.length - this.#rows + this.#row;
    let   newCursor  = 0;
    let   cells      = [];

    this.#columns = columns;
    this.#lines   = [];

    for (const [i, line] of old.entries()) {
      const cursorAt = (i === cursorLine) ? (cells.length + this.#column) : -1;

      cells.push(...line);

      if (this.#wrapped.delete(line)) {
        newCursor = (cursorAt < 0) ? newCursor : cursorAt;
        continue;
      }

      const start  = this.#lines.length;
      const at     = Math.max(cursorAt, newCursor);
      const length = Math.max(cells.findLastIndex((c) => c !== ' ') + 1, 1);

      for (let j = 0; j < length; j += columns) {
        const row = this.#blankLine();

        row.splice(0, columns, ...cells.slice(j, j + columns));
        row.push(...this.#blankLine().slice(row.length));
        this.#lines.push(row);

        if ((j + columns) < length) {
          this.#wrapped.add(row);
        }
      }

      if ((i === cursorLine) || (newCursor > 0)) {
        this.#row    = start + Math.floor(at / columns);
        this.#column = at % columns;
        newCursor    = 0;
      }

      cells = [];
    }

    while (this.#lines.length < this.#rows) {
      this.#lines.push(this.#blankLine());
    }

    // The blank rows at the foot of the screen are not lines of anything.
    while ((this.#lines.length > this.#rows)
        && (this.#row < (this.#lines.length - 1))
        && this.#lines[this.#lines.length - 1].every((c) => c === ' ')) {
      this.#lines.pop();
    }

    this.#row -= this.#lines.length - this.#rows;
  }

  /**
   * Writes to the screen.
   *
   * @param {string} text The text.
   */
  write(text) {
    for (const { text: cell, width } of TextWidth.cells(text)) {
      if (cell.startsWith('\x1b')) {
        this.#control(cell);
      } else if (cell === '\r') {
        this.#column = 0;
      } else if (cell === '\n') {
        this.#lineFeed();
      } else if (cell === '\r\n') {
        this.#column = 0;
        this.#lineFeed();
      } else {
        this.#print(cell, width);
      }
    }
  }

  /** @returns {Array<string>} A new blank line. */
  #blankLine() {
    return Array.from({ length: this.#columns }, () => ' ');
  }

  /**
   * Does what a control sequence says.
   *
   * @param {string} sequence The sequence.
   */
  #control(sequence) {
    const [, digits, final] = /^\S\[(\d*)([A-Z])$/.exec(sequence) ?? [];
    const count             = Number(digits || '1');
    const first             = this.#lines.length - this.#rows;

    switch (final) {
      case 'A': {
        this.#row = Math.max(this.#row - count, 0);
        break;
      }

      case 'B': {
        this.#row = Math.min(this.#row + count, this.#rows - 1);
        break;
      }

      case 'C': {
        this.#column = Math.min(this.#column + count, this.#columns - 1);
        break;
      }

      case 'H': {
        this.#row    = 0;
        this.#column = 0;
        break;
      }

      case 'J': {
        const isAll = (digits === '2');

        if (!isAll && (this.#row === 0) && (this.#column === 0)) {
          this.#lines.push(
            ...Array.from({ length: this.#rows }, () => this.#blankLine()));
          break;
        }

        for (let i = isAll ? 0 : this.#row; i < this.#rows; i++) {
          const from = (isAll || (i > this.#row)) ? 0 : this.#column;

          this.#lines[first + i].fill(' ', from);
        }

        break;
      }

      case 'K': {
        this.#lines[first + this.#row].fill(
          ' ', Math.min(this.#column, this.#columns - 1));
        break;
      }

      default: {
        throw new Error(`Unexpected sequence: ${JSON.stringify(sequence)}`);
      }
    }
  }

  /**
   * Goes to the next row, scrolling at the last one.
   */
  #lineFeed() {
    if (this.#row === (this.#rows - 1)) {
      this.#lines.push(this.#blankLine());
    } else {
      this.#row++;
    }
  }

  /**
   * Prints a cluster.
   *
   * @param {string} cell The cluster.
   * @param {number} width Its width.
   */
  #print(cell, width) {
    if (/\p{Cc}/u.test(cell)) {
      throw new Error(`Unexpected character: ${JSON.stringify(cell)}`);
    }

    if ((this.#column + width) > this.#columns) {
      this.#wrapped.add(
        this.#lines[this.#lines.length - this.#rows + this.#row]);
      this.#column = 0;
      this.#lineFeed();
    }

    const line   = this.#lines[this.#lines.length - this.#rows + this.#row];
    const before = line.slice(0, this.#column).findLast((c) => c !== '') ?? ' ';

    // What a terminal does then is not something to rely on.
    if (TextWidth.cells(before + cell).length === 1) {
      throw new Error(`Joins what is before it: ${JSON.stringify(cell)}`);
    }

    line[this.#column] = cell;

    if (width === 2) {
      line[this.#column + 1] = '';
    }

    this.#column += width;
  }

  static {
    Object.freeze(this);
  }
}
