import { BaseFabricValue, FabricInstance } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * A literal value in a parsed expression, per the manual's Flan page: a value
 * written as itself (FVAL1's syntax, with Flan's broad tag forms), with no
 * expression inside it. It holds the value, which was made once, when the
 * literal was parsed. Wherever a value stands in a parsed expression (as an
 * expression's `primary`, an argument, or a part of a construction), it is
 * held in one of these, so that a node is never a bare value. Make one with
 * {@link Literal.of}.
 *
 * As a value, it is the instance `core.flan.ast.Literal@1 { value }` (see the
 * manual's page on Flan AST types). The value is held as it is, whatever it
 * is, a Flan AST node included: nothing looks inside it.
 */
export class Literal extends FabricInstance {
  /** @type {BaseFabricValue} The value. */
  #value;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link Literal.of} rather than calling this
   * directly.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(value, span = null) {
    BaseFabricValue.mustBeValue(value);
    const theSpan = AstPayload.spanOf(span);

    super(Literal.TAG, AstPayload.payload([['value', value]], theSpan));

    this.#value = value;
    this.#span  = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'literal'} The kind of node this is. */
  get kind() {
    return 'literal';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {BaseFabricValue} The value. */
  get value() {
    return this.#value;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Literal');

  /**
   * Makes an instance.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Literal} The instance.
   */
  static of(value, span = null) {
    return new Literal(value, span);
  }

  static {
    Object.freeze(this);
  }
}
