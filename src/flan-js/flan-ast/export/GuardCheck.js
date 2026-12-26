import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/OptionalGuard').OptionalGuard} OptionalGuard */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * A `GuardCheck`, per the manual's page on Flan AST types: an expression
 * which evaluates its expression, then its guard, and produces the
 * expression's value if the guard accepts it, an error if not. It is what
 * <code><i>expr</i> :: <i>guard</i></code> within an expression parses to.
 * With an `OptionalGuard`, the expression may produce `void`, which is not
 * checked, and is then what the `GuardCheck` produces. Make one with
 * {@link GuardCheck.of}.
 *
 * As a value, it is the pickle `core.flan.ast.GuardCheck@1 { expr, guard }`
 * (see the manual's page on Flan AST types).
 */
export class GuardCheck extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The expression whose value is checked. */
  #expr;

  /** @type {VarRef|OptionalGuard} The guard, as written. */
  #guard;

  /**
   * Constructs an instance. Use {@link GuardCheck.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} expr The expression whose value is checked.
   * @param {VarRef|OptionalGuard} guard The guard.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(expr, guard, span = null) {
    if (!AstPayload.isExpression(expr)) {
      throw FlanArgError.mustBe('expr', AstPayload.EXPRESSION_TYPES);
    } else if (!((guard instanceof FabricPickle)
        && GuardCheck.GUARD_KINDS.includes(/** @type {*} */ (guard).kind))) {
      throw FlanArgError.mustBe('guard', 'VarRef|OptionalGuard');
    }

    const theSpan = AstPayload.spanOf(span);

    super(GuardCheck.TAG,
      AstPayload.payload([['expr', expr], ['guard', guard]], theSpan));

    this.#expr  = expr;
    this.#guard = guard;
    this.#span  = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression whose value is checked. */
  get expr() {
    return this.#expr;
  }

  /** @returns {VarRef|OptionalGuard} The guard, as written. */
  get guard() {
    return this.#guard;
  }

  /**
   * @returns {VarRef} The reference to the guard: `guard`, or the one inside
   * it if that is an `OptionalGuard`.
   */
  get guardRef() {
    const guard = this.#guard;

    return (guard.kind === 'optionalGuard') ? guard.guard : guard;
  }

  /** @returns {'guardCheck'} The kind of node this is. */
  get kind() {
    return 'guardCheck';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The kinds of node its guard may be. */
  static GUARD_KINDS = Object.freeze(['varRef', 'optionalGuard']);

  /** @type {string} What is written between the expression and the guard. */
  static OPERATOR = '::';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('GuardCheck');

  /**
   * Makes a pickle.
   *
   * @param {FlanExpression} expr The expression whose value is checked.
   * @param {VarRef|OptionalGuard} guard The guard.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {GuardCheck} The instance.
   */
  static of(expr, guard, span = null) {
    return new GuardCheck(expr, guard, span);
  }

  static {
    Object.freeze(this);
  }
}
