import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `void` wrangler, per the manual's Flan page: two or more expressions with
 * a `??` between each and the next, `a ?? b ?? c`. It produces what the first
 * of them to produce a value produces, evaluating them left to right and none
 * after that one; if none produces a value, it produces none. The expressions
 * after the first are the **alternatives**. It holds the expressions. Make
 * one with {@link VoidWrangler.of}.
 *
 * `a ?? b ?? c` means `a ?? (b ?? c)`, and an instance holds the three
 * expressions side by side: the first to produce a value is the same either
 * way, and an error in `c` is reported as in one alternative, not in two.
 *
 * As a value, it is the instance
 * `core.flan.ast.VoidWrangler@1 { operands }` (see the manual's page on
 * Flan AST types).
 */
export class VoidWrangler extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {ReadonlyArray<FlanExpression>} The expressions, two or more. */
  #operands;

  /**
   * Constructs an instance. Use {@link VoidWrangler.of} rather than calling
   * this directly.
   *
   * @param {Array<FlanExpression>} operands The expressions, two or more.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(operands, span = null) {
    if (!Array.isArray(operands) || (operands.length < 2)
        || !operands.every((o) => AstPayload.isExpression(o))) {
      throw FabrivalArgumentError.mustBe(
        'operands', 'Array<Literal|VarRef|Construction|Call|Apply|VoidWrangler> of two or more');
    }

    const theOperands = Object.freeze([...operands]);
    const theSpan     = AstPayload.spanOf(span);

    super(VoidWrangler.TAG, AstPayload.payload(
      [['operands', AstPayload.array(theOperands)]], theSpan));

    this.#operands = theOperands;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'voidWrangler'} The kind of node this is. */
  get kind() {
    return 'voidWrangler';
  }

  /** @returns {ReadonlyArray<FlanExpression>} The expressions, two or more. */
  get operands() {
    return this.#operands;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The operator, written between the expressions. */
  static OPERATOR = '??';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VoidWrangler');

  /**
   * Makes an instance.
   *
   * @param {Array<FlanExpression>} operands The expressions, two or more.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VoidWrangler} The instance.
   */
  static of(operands, span = null) {
    return new VoidWrangler(operands, span);
  }

  static {
    Object.freeze(this);
  }
}
