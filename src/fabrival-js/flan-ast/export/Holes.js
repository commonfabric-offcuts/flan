import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A run of holes in an array construction, per the manual's page on Flan AST
 * types: `void` (one hole) or `void * <count>`, where the count is a number
 * literal or an expression. It holds the expression for the count, a
 * `Literal` when the count is written as a number; the count must be a
 * positive `int`. Make one with {@link Holes.of}.
 *
 * As a value, it is the instance `core.flan.ast.Holes@1 { count }` (see the
 * manual's page on Flan AST types).
 */
export class Holes extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The count. */
  #count;

  /**
   * Constructs an instance. Use {@link Holes.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} count The count, an expression node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(count, span = null) {
    if (!AstPayload.isExpression(count)) {
      throw FabrivalArgumentError.mustBe(
        'count',
        'Literal|VarRef|Construction|Call|VoidWrangler|Intrinsics');
    }

    const theSpan = AstPayload.spanOf(span);

    super(Holes.TAG, AstPayload.payload([['count', count]], theSpan));

    this.#count = count;
    this.#span  = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The count. */
  get count() {
    return this.#count;
  }

  /** @returns {'holes'} The kind of node this is. */
  get kind() {
    return 'holes';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Holes');

  /**
   * Makes an instance.
   *
   * @param {FlanExpression} count The count.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Holes} The instance.
   */
  static of(count, span = null) {
    return new Holes(count, span);
  }

  static {
    Object.freeze(this);
  }
}
