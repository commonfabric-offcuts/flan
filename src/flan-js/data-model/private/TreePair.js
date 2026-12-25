/**
 * A node of a tree which `Trees` makes: a sequence which is one tree's items and
 * then another's, each of the two a `TreePair` or a piece. What it is made of
 * never changes, though it is not frozen, which would cost more than the rest of
 * making one: it has nothing to set.
 */
export class TreePair {
  /** @type {*} The first part. */
  #left;

  /** @type {*} The part after it. */
  #right;

  /** @type {number} The number of items. */
  #length;

  /** @type {number} The number of items which count (see `Trees`). */
  #size;

  /** @type {number} How many levels there are above the lowest piece. */
  #height;

  /**
   * Constructs an instance. `Trees` sees to it that the parts are of nearly the
   * same height.
   *
   * @param {*} left The first part.
   * @param {*} right The part after it.
   * @param {number} size The number of items of both which count.
   */
  constructor(left, right, size) {
    this.#left   = left;
    this.#right  = right;
    this.#length = left.length + right.length;
    this.#size   = size;
    this.#height =
      1 + Math.max(TreePair.heightOf(left), TreePair.heightOf(right));
  }

  //
  // Instance members
  //

  /** @returns {*} The first part. */
  get left() {
    return this.#left;
  }

  /** @returns {number} The number of items. */
  get length() {
    return this.#length;
  }

  /** @returns {*} The part after the first. */
  get right() {
    return this.#right;
  }

  /** @returns {number} The number of items which count (see `Trees`). */
  get size() {
    return this.#size;
  }

  //
  // Static members
  //

  /**
   * Gets how many levels a tree has above its lowest piece.
   *
   * @param {*} tree The tree.
   * @returns {number} The number, `0` for one piece.
   */
  static heightOf(tree) {
    return (tree instanceof TreePair) ? tree.#height : 0;
  }

  static {
    Object.freeze(this);
  }
}
