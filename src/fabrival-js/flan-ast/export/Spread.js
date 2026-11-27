import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * One spread, per the manual's page on Flan AST types: `...` and an
 * expression, as an entry of a record construction, standing for the
 * properties of the record the expression yields; or as an argument of a
 * `Call`, standing for the elements of the array the expression yields, as
 * arguments. Which of these it is, is where it stands, and so is the type its
 * value must be (a `record`, or among arguments an `array`, which has no
 * hole); the `Construction` or the `Call` it is in places what the value
 * holds. (A spread in an array literal is not a node: the array it spreads is
 * an argument of the `concat` call the literal desugars to.) Make one with
 * {@link Spread.of}.
 *
 * As a value, it is the instance `core.flan.ast.Spread@1 { expression }` (see
 * the manual's page on Flan AST types).
 */
export class Spread extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The expression. */
  #expression;

  /**
   * Constructs an instance. Use {@link Spread.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} expression The expression, an expression node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(expression, span = null) {
    if (!AstPayload.isExpression(expression)) {
      throw FabrivalArgumentError.mustBe(
        'expression', 'Literal|VarRef|Construction|Call|VoidWrangler');
    }

    const theSpan = AstPayload.spanOf(span);

    super(Spread.TAG,
      AstPayload.payload([['expression', expression]], theSpan));

    this.#expression = expression;
    this.#span       = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression. */
  get expression() {
    return this.#expression;
  }

  /** @returns {'spread'} The kind of node this is. */
  get kind() {
    return 'spread';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Spread');

  /**
   * Makes an instance.
   *
   * @param {FlanExpression} expression The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Spread} The instance.
   */
  static of(expression, span = null) {
    return new Spread(expression, span);
  }

  static {
    Object.freeze(this);
  }
}
