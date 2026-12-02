import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `Loop`, per the manual's page on Flan AST types: an expression which
 * evaluates its expression again and again, forever, discarding what each
 * evaluation produces. Only an escape (or an error) ends it. The syntax
 * `while (<cond>) <block>` parses to a `Loop` inside blocks with breakers
 * (see the manual's Flan page); there is no syntax for a bare `Loop`. Make
 * one with {@link Loop.of}.
 *
 * As a value, it is the instance `core.flan.ast.Loop@1 { expr }` (see the
 * manual's page on Flan AST types).
 */
export class Loop extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The expression evaluated on each iteration. */
  #expr;

  /**
   * Constructs an instance. Use {@link Loop.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} expr The expression evaluated on each
   *   iteration.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(expr, span = null) {
    if (!AstPayload.isExpression(expr)) {
      throw FabrivalArgumentError.mustBe('expr', Loop.#EXPRESSION);
    }

    const theSpan = AstPayload.spanOf(span);

    super(Loop.TAG, AstPayload.payload([['expr', expr]], theSpan));

    this.#expr = expr;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression evaluated on each iteration. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'loop'} The kind of node this is. */
  get kind() {
    return 'loop';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a `while`. */
  static WHILE_KEYWORD = 'while';

  /** @type {string} The word which ends a `while`'s loop early. */
  static BREAK_KEYWORD = 'break';

  /** @type {string} The word which starts a `while`'s next iteration. */
  static CONTINUE_KEYWORD = 'continue';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Loop');

  /** @type {string} What the expression must be, for argument errors. */
  static #EXPRESSION =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /**
   * Makes an instance.
   *
   * @param {FlanExpression} expr The expression evaluated on each
   *   iteration.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Loop} The instance.
   */
  static of(expr, span = null) {
    return new Loop(expr, span);
  }

  static {
    Object.freeze(this);
  }
}
