import { FabricError } from '#x/error/FabricError';


/**
 * Error reported when text (a value, a stream of values, or an expression)
 * does not parse. Carries the 1-based line and column at which the problem
 * was detected.
 */
export class FabricSyntaxError extends FabricError {
  /** @type {number} The 1-based line number. */
  #line;

  /** @type {number} The 1-based column number. */
  #column;

  /**
   * Constructs an instance.
   *
   * @param {string} message The message, without any location information.
   * @param {number} line The 1-based line number.
   * @param {number} column The 1-based column number.
   */
  constructor(message, line, column) {
    super(`${line}:${column}: ${message}`);
    this.#line   = line;
    this.#column = column;
  }

  /** @returns {number} The 1-based column number. */
  get column() {
    return this.#column;
  }

  /** @returns {number} The 1-based line number. */
  get line() {
    return this.#line;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
