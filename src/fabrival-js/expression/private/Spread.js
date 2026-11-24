import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * One spread, per the manual's Flan page: `...` and an expression, as an
 * element of an array literal or an entry of a record literal, standing for
 * the elements (holes included) of the array or the properties of the record
 * the expression yields; or as an argument of a method, standing for the
 * elements of the array the expression yields, as arguments. It holds the
 * expression, the position it is at, and its source text, for errors. The
 * result must be of the type the position takes (an `array`, or for a record
 * literal a `record`), and, among a method's arguments, have no hole; the
 * `Construction` or the `Access` it is in places what the result holds. Make
 * one with {@link Spread.of}.
 */
export class Spread {
  /** @type {string} The position, one of {@link Spread.POSITIONS}. */
  #position;

  /** @type {string} The source text, from the `...` on. */
  #text;

  /** @type {Expression} The expression. */
  #expression;

  /**
   * Constructs an instance. Use {@link Spread.of} rather than calling this
   * directly.
   *
   * @param {string} position The position, one of {@link Spread.POSITIONS}:
   *   `array` or `record` for an entry of a literal of that type, `argument`
   *   for an argument of a method.
   * @param {string} text The source text, from the `...` on.
   * @param {Expression} expression The expression.
   */
  constructor(position, text, expression) {
    if (!Spread.POSITIONS.includes(position)) {
      throw FabrivalArgumentError.mustBeOneOf('position', Spread.POSITIONS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (expression?.kind !== 'expression') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    this.#position   = position;
    this.#text       = text;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Expression} The expression. */
  get expression() {
    return this.#expression;
  }

  /** @returns {'spread'} The kind of node this is. */
  get kind() {
    return 'spread';
  }

  /** @returns {string} The position, one of {@link Spread.POSITIONS}. */
  get position() {
    return this.#position;
  }

  /** @returns {string} The source text, from the `...` on. */
  get text() {
    return this.#text;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The positions of a spread: an entry of an
   * array literal or of a record literal, and an argument of a method.
   */
  static POSITIONS = Object.freeze(['array', 'record', 'argument']);

  /**
   * Makes an instance.
   *
   * @param {string} position The position, one of {@link Spread.POSITIONS}.
   * @param {string} text The source text, from the `...` on.
   * @param {Expression} expression The expression.
   * @returns {Spread} The instance.
   */
  static of(position, text, expression) {
    return new Spread(position, text, expression);
  }

  static {
    Object.freeze(this);
  }
}
