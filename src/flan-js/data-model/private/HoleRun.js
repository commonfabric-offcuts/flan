/**
 * A run of holes in an array, however long: a piece of a `FabricArray`.
 */
export class HoleRun {
  /** @type {number} The number of holes. */
  #length;

  /**
   * Constructs an instance.
   *
   * @param {number} length The number of holes.
   */
  constructor(length) {
    this.#length = length;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The number of holes. */
  get length() {
    return this.#length;
  }

  static {
    Object.freeze(this);
  }
}
