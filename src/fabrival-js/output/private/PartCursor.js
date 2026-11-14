/** @typedef {import('#p/LinePart').LinePart} LinePart */

/**
 * A position within the parts of a line being wrapped, for `RenderedLine`,
 * marking what remains to be placed: the parts from one cell of one part
 * onward. Taking from it moves it forward, so that wrapping a line looks at
 * each cell a bounded number of times, however many pieces the line is cut
 * into.
 */
export class PartCursor {
  /** @type {ReadonlyArray<LinePart>} The parts. */
  #parts;

  /** @type {number} The index of the part the position is in. */
  #index = 0;

  /** @type {number} The index of the position's cell within its part. */
  #cell = 0;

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
   * cells after the last cell which fits along with it. Always takes at
   * least one cell, so that a cell wider than the room still makes progress.
   *
   * @param {number} room The columns available.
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

      const { cells } = part;
      const start     = this.#cell;
      let   end       = start;
      let   used      = 0;

      while ((end < cells.length) && (used + cells[end].width <= left)) {
        used += cells[end].width;
        end++;
      }

      if ((end === start) && (taken.length === 0) && (end < cells.length)) {
        // Nothing fits, so we take the first cell anyway.
        used = cells[end].width;
        end++;
      }

      if (end !== start) {
        taken.push(part.slice(start, end));
      }

      this.#cell     = end;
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
    const part   = this.#parts[this.#index];
    const result = part.slice(this.#cell, part.cells.length);

    this.#columns -= part.columns - this.#passed;
    this.#index++;
    this.#cell   = 0;
    this.#passed = 0;

    return result;
  }

  static {
    Object.freeze(this);
  }
}
