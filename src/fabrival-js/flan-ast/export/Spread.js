import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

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
 *
 * As a value, it is the instance
 * `core.flan.ast.Spread@1 { position, expression }` (see the manual's page on
 * Flan AST types).
 */
export class Spread extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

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
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(position, text, expression, span = null) {
    if (!Spread.POSITIONS.includes(position)) {
      throw FabrivalArgumentError.mustBeOneOf('position', Spread.POSITIONS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (expression?.kind !== 'expression') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    const theSpan = AstPayload.spanOf(span);

    super(Spread.TAG, AstPayload.payload([
      ['expression', expression],
      ['position',   AstPayload.symbol(position)]
    ], theSpan));

    this.#position   = position;
    this.#text       = text;
    this.#expression = expression;
    this.#span       = theSpan;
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

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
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

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Spread');

  /**
   * Makes an instance.
   *
   * @param {string} position The position, one of {@link Spread.POSITIONS}.
   * @param {string} text The source text, from the `...` on.
   * @param {Expression} expression The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Spread} The instance.
   */
  static of(position, text, expression, span = null) {
    return new Spread(position, text, expression, span);
  }

  static {
    Object.freeze(this);
  }
}
