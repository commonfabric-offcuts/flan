import { FlanArgError } from '@this/error';

/**
 * The limits past which a writer cuts a value's text short, for a form which is
 * never read back: how much of the value it writes before it writes, in place
 * of the rest, the size of the whole. Each is a positive integer, or
 * `Infinity` for no limit.
 *
 * The last two, `maxText` and `maxLines`, are not of a part of the value but of
 * the text as a whole, and a writer does not check them. Instead, the caller
 * gives the writer a sink which stops it at the first of the two which it
 * reaches (`@this/output`'s `LimitSink`).
 */
export class CutLimits {
  /** @type {number} The most levels of nesting written. */
  #maxDepth;

  /**
   * @type {number} The most elements of an array, entries of a record, or
   * arguments of a message written.
   */
  #maxItems;

  /**
   * @type {number} The most code points of a string, or bytes of a `blob`,
   * written.
   */
  #maxLength;

  /** @type {number} The most code points of the whole text. */
  #maxText;

  /** @type {number} The most lines of the whole text. */
  #maxLines;

  /**
   * Constructs an instance.
   *
   * @param {number} maxDepth The most levels of nesting, counted as FVAL1's
   *   reader counts them: each array, record, and pickle is a level, and a
   *   message is two, itself and its argument list. An object's state is a
   *   record, so a level too.
   * @param {number} maxItems The most elements of an array (with each run of
   *   holes as one), entries of a record, or arguments of a message (its
   *   positional and keyword ones together).
   * @param {number} maxLength The most code points of a string, or bytes of a
   *   `blob`.
   * @param {number} [maxText] The most code points of the whole text. Default
   *   `Infinity`.
   * @param {number} [maxLines] The most lines of the whole text. Default
   *   `Infinity`.
   */
  constructor(maxDepth, maxItems, maxLength, maxText = Infinity,
      maxLines = Infinity) {
    this.#maxDepth  = CutLimits.#mustBeLimit('maxDepth', maxDepth);
    this.#maxItems  = CutLimits.#mustBeLimit('maxItems', maxItems);
    this.#maxLength = CutLimits.#mustBeLimit('maxLength', maxLength);
    this.#maxText   = CutLimits.#mustBeLimit('maxText', maxText);
    this.#maxLines  = CutLimits.#mustBeLimit('maxLines', maxLines);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The most levels of nesting written. */
  get maxDepth() {
    return this.#maxDepth;
  }

  /**
   * @returns {number} The most elements of an array, entries of a record, or
   * arguments of a message written.
   */
  get maxItems() {
    return this.#maxItems;
  }

  /**
   * @returns {number} The most code points of a string, or bytes of a `blob`,
   * written.
   */
  get maxLength() {
    return this.#maxLength;
  }

  /** @returns {number} The most lines of the whole text. */
  get maxLines() {
    return this.#maxLines;
  }

  /** @returns {number} The most code points of the whole text. */
  get maxText() {
    return this.#maxText;
  }

  /**
   * Tells whether these limits are the same as others.
   *
   * @param {CutLimits} other The others.
   * @returns {boolean} `true` iff so.
   */
  sameAs(other) {
    return (this.#maxDepth === other.#maxDepth)
      && (this.#maxItems === other.#maxItems)
      && (this.#maxLength === other.#maxLength)
      && (this.#maxText === other.#maxText)
      && (this.#maxLines === other.#maxLines);
  }

  //
  // Static members
  //

  /** @type {CutLimits} No limits, with which nothing is cut. */
  static NONE = new CutLimits(Infinity, Infinity, Infinity);

  /**
   * Checks that an argument is a limit.
   *
   * @param {string} name The argument's name, for the error.
   * @param {number} value The argument.
   * @returns {number} `value`.
   * @throws {FlanArgError} Thrown if it is not one.
   */
  static #mustBeLimit(name, value) {
    if ((value !== Infinity)
        && !(Number.isSafeInteger(value) && (value >= 1))) {
      throw FlanArgError.mustBeOneOf(name, ['positive integer', 'Infinity']);
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
