/**
 * A run of code points in a string, as numbers: a piece of a `FabricString`,
 * for a part of it which has a surrogate in it (see `TextPiece`). It never
 * changes, though it is not frozen, for the reason that a `TreePair` is not.
 */
export class PointRun {
  /** @type {Uint32Array} The code points. */
  #points;

  /** @type {number} How many more units its text may have. */
  #extra;

  /**
   * Constructs an instance.
   *
   * @param {Uint32Array} points The code points, which nothing changes from
   *   here on. It may be part of a larger `ArrayBuffer`.
   * @param {number} extra What {@link #extra} is to be.
   */
  constructor(points, extra) {
    this.#points = points;
    this.#extra  = extra;
  }

  /**
   * @returns {number} How many of the code points may take two code units of a
   * text in the form which `FlanText` defines, where any other takes one: those
   * past `U+FFFF`, and each trail surrogate, which has a mark before it if it
   * is the second half of a split pair.
   */
  get extra() {
    return this.#extra;
  }

  /** @returns {number} The number of code points. */
  get length() {
    return this.#points.length;
  }

  /** @returns {Uint32Array} The code points, only to be read. */
  get points() {
    return this.#points;
  }

  static {
    Object.freeze(this);
  }
}
