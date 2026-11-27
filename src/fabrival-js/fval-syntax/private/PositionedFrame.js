import { ValueFrame } from '#p/ValueFrame';

/**
 * A {@link ValueFrame} which also keeps positions, for a grammar which asks
 * for the positions of a construction's items (see
 * `BaseValueParser._impl_wantsItemPositions()`). A separate class, so that
 * the frames of a grammar which does not ask (FVAL1's) are no bigger for it.
 */
export class PositionedFrame extends ValueFrame {
  /**
   * @type {number} The position of the container's opening token (the `[`,
   * the `{`, or an instance's `#`).
   */
  start = 0;

  /**
   * @type {Array<number>} The positions of the container's items, as
   * `BaseValueParser._impl_construct()` takes them.
   */
  spans = [];

  /**
   * @type {Array<number>} For an array, the positions of the counts of its
   * runs of holes written with a number, as
   * `BaseValueParser._impl_construct()` takes them.
   */
  counts = [];

  /**
   * @type {Array<number>} For a record, the positions of the keys of its
   * `[key, value]` entries, as `BaseValueParser._impl_construct()` takes
   * them.
   */
  keys = [];

  /**
   * Constructs an instance.
   *
   * @param {string} kind What is open; see `ValueFrame`.
   * @param {number} depth The nesting depth; see `ValueFrame`.
   * @param {number} start The position of the opening token.
   */
  constructor(kind, depth, start) {
    super(kind, depth);
    this.start = start;
  }

  static {
    Object.freeze(this);
  }
}
