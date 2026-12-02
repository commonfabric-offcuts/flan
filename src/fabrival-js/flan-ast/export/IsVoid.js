import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * An `IsVoid`, per the manual's page on Flan AST types: an expression which
 * evaluates its expression, fully, and produces `true` if that produced no
 * value (`void`), or `false` if it produced a value, discarding the value.
 * The prefix operator `?` (has a value) parses to a call of `op !` on an
 * `IsVoid` (see the manual's Flan page); there is no syntax for a bare
 * `IsVoid`. Make one with {@link IsVoid.of}.
 *
 * As a value, it is the instance `core.flan.ast.IsVoid@1 { expr }` (see the
 * manual's page on Flan AST types).
 */
export class IsVoid extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The expression tested. */
  #expr;

  /**
   * Constructs an instance. Use {@link IsVoid.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} expr The expression tested.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(expr, span = null) {
    if (!AstPayload.isExpression(expr)) {
      throw FabrivalArgumentError.mustBe('expr', IsVoid.#EXPRESSION);
    }

    const theSpan = AstPayload.spanOf(span);

    super(IsVoid.TAG, AstPayload.payload([['expr', expr]], theSpan));

    this.#expr = expr;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression tested. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'isVoid'} The kind of node this is. */
  get kind() {
    return 'isVoid';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('IsVoid');

  /** @type {string} What the expression must be, for argument errors. */
  static #EXPRESSION =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /**
   * Makes an instance.
   *
   * @param {FlanExpression} expr The expression tested.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {IsVoid} The instance.
   */
  static of(expr, span = null) {
    return new IsVoid(expr, span);
  }

  static {
    Object.freeze(this);
  }
}
