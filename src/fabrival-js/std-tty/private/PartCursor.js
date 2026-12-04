import { TextWidth } from '@this/text-width';

/** @typedef {import('#p/LinePart').LinePart} LinePart */
/** @typedef {import('@this/text-width').TextCell} TextCell */

/**
 * A position within the parts of a line being wrapped, for `RenderedLine`,
 * marking what remains to be placed: the parts from one cell of one part
 * onward. Taking from it moves it forward, so that wrapping a line looks at
 * each cell a bounded number of times, however many pieces the line is cut
 * into. It walks the cells of the part it is in as it goes, one at a time,
 * so that it holds a cell at a time rather than every cell of a part; and a
 * part all of printable ASCII, a one-column cell per character, it cuts by
 * count without walking its cells at all.
 */
export class PartCursor {
  /** @type {ReadonlyArray<LinePart>} The parts. */
  #parts;

  /** @type {number} The index of the part the position is in. */
  #index = 0;

  /**
   * @type {number} The index of the position within its part's text, in
   * UTF-16 code units: the start of the position's cell.
   */
  #offset = 0;

  /**
   * @type {?boolean} Whether the position's part is all printable ASCII
   * (see `TextWidth.isPrintableAscii()`), or `null` before that is known.
   */
  #ascii = null;

  /**
   * @type {?Iterator<TextCell>} The cells of the position's part from the
   * position on (after {@link #pending}), or `null` before any are walked.
   */
  #cells = null;

  /**
   * @type {?TextCell} The position's cell, when it has been walked to but
   * not taken (it did not fit), or `null`.
   */
  #pending = null;

  /** @type {number} The columns of the position's part before its cell. */
  #passed = 0;

  /** @type {number} The columns which remain. */
  #columns;

  /**
   * Constructs an instance, at the start of the parts.
   *
   * @param {ReadonlyArray<LinePart>} parts The parts.
   * @param {number} columns The columns the parts take, all told.
   */
  constructor(parts, columns) {
    this.#parts   = parts;
    this.#columns = columns;
  }

  /** @returns {number} The columns which remain. */
  get columns() {
    return this.#columns;
  }

  /**
   * Takes everything which remains: the rest of the position's part, and
   * every part after it.
   *
   * @returns {Array<LinePart>} What was taken.
   */
  takeAll() {
    const taken = [];

    while (this.#index < this.#parts.length) {
      taken.push(this.#takeRestOfPart());
    }

    return taken;
  }

  /**
   * Takes as many of the remaining parts (and cells of the first part which
   * does not fit whole) as fit in a number of columns, taking the zero-width
   * cells after the last cell which fits along with it. No cell is wider
   * than two columns, so with the room at least that, this takes at least
   * one cell whenever any remain.
   *
   * @param {number} room The columns available, at least 2.
   * @returns {Array<LinePart>} What was taken.
   */
  take(room) {
    const taken = [];
    let   left  = room;

    while (this.#index < this.#parts.length) {
      const part = this.#parts[this.#index];
      const rest = part.columns - this.#passed;

      if (rest <= left) {
        taken.push(this.#takeRestOfPart());
        left -= rest;
        continue;
      }

      const start = this.#offset;
      const used  = this.#isAscii(part)
        ? this.#skip(left)
        : this.#walk(part, left);
      const end   = this.#offset;

      if (end !== start) {
        taken.push(part.slice(start, end, used));
      }

      this.#passed  += used;
      this.#columns -= used;
      break;
    }

    return taken;
  }

  /**
   * Takes the rest of the position's part, moving to the start of the next.
   *
   * @returns {LinePart} The rest of the part, possibly with no text.
   */
  #takeRestOfPart() {
    const part    = this.#parts[this.#index];
    const columns = part.columns - this.#passed;
    const result  = part.slice(this.#offset, part.text.length, columns);

    this.#columns -= columns;
    this.#index++;
    this.#offset  = 0;
    this.#passed  = 0;
    this.#ascii   = null;
    this.#cells   = null;
    this.#pending = null;

    return result;
  }

  /**
   * Indicates whether the position's part is all printable ASCII, finding
   * out once per part.
   *
   * @param {LinePart} part The position's part.
   * @returns {boolean} `true` iff it is.
   */
  #isAscii(part) {
    if (this.#ascii === null) {
      this.#ascii = TextWidth.isPrintableAscii(part.text);
    }

    return this.#ascii;
  }

  /**
   * Moves the position past a number of characters of a part all of
   * printable ASCII, a one-column cell per character, so that many columns.
   * The part has more columns left than that.
   *
   * @param {number} room The columns available.
   * @returns {number} The columns moved past: `room`.
   */
  #skip(room) {
    this.#offset += room;
    return room;
  }

  /**
   * Walks the position's part's cells as far as they fit in a number of
   * columns, moving the position past them, and leaving the first cell
   * which does not fit as the position's.
   *
   * @param {LinePart} part The position's part.
   * @param {number} room The columns available.
   * @returns {number} The columns walked past.
   */
  #walk(part, room) {
    let used = 0;

    for (;;) {
      const cell = this.#nextCell(part);

      if ((cell === null) || ((used + cell.width) > room)) {
        this.#pending = cell;
        return used;
      }

      used         += cell.width;
      this.#offset += cell.text.length;
    }
  }

  /**
   * Gets the position's cell, walking to it if need be, without taking it:
   * the cell put back last (see {@link #pending}), or the next of the part's
   * cells.
   *
   * @param {LinePart} part The position's part.
   * @returns {?TextCell} The cell, or `null` if the part has no more.
   */
  #nextCell(part) {
    const pending = this.#pending;

    if (pending !== null) {
      this.#pending = null;
      return pending;
    }

    if (this.#cells === null) {
      this.#cells = TextWidth.cellIterator(part.text);
    }

    const { value, done } = this.#cells.next();

    return done ? null : value;
  }

  static {
    Object.freeze(this);
  }
}
