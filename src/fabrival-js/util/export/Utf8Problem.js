import { FabrivalArgumentError } from '@this/error';

/**
 * Where a byte sequence stops being well-formed UTF-8: the offset of the
 * first byte of the invalid sequence, and the line and column (counted in
 * code points, as every syntax error is located) at which that sequence
 * begins, computed over the well-formed prefix.
 */
export class Utf8Problem {
  /** @type {number} The byte offset of the invalid sequence. */
  #offset;

  /** @type {number} The 1-based line at the invalid sequence. */
  #line;

  /** @type {number} The 1-based column at the invalid sequence. */
  #column;

  /**
   * Constructs an instance.
   *
   * @param {number} offset The byte offset of the invalid sequence.
   * @param {number} line The 1-based line at the invalid sequence.
   * @param {number} column The 1-based column at the invalid sequence.
   */
  constructor(offset, line, column) {
    Utf8Problem.#requireCount('offset', offset);
    Utf8Problem.#requireCount('line', line);
    Utf8Problem.#requireCount('column', column);

    this.#offset = offset;
    this.#line   = line;
    this.#column = column;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The 1-based column at the invalid sequence. */
  get column() {
    return this.#column;
  }

  /** @returns {number} The 1-based line at the invalid sequence. */
  get line() {
    return this.#line;
  }

  /** @returns {number} The byte offset of the invalid sequence. */
  get offset() {
    return this.#offset;
  }

  //
  // Static members
  //

  /**
   * Checks that a constructor argument is a non-negative integer.
   *
   * @param {string} name The argument's name.
   * @param {number} value The value.
   */
  static #requireCount(name, value) {
    if (!Number.isInteger(value) || (value < 0)) {
      throw FabrivalArgumentError.mustBeNonNegativeInteger(name, value);
    }
  }

  static {
    Object.freeze(this);
  }
}
