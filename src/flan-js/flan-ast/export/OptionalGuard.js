import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * An `OptionalGuard`, per the manual's page on Flan AST types: the
 * <code>:: ?<i>guard</i></code> result guard on a `Function`, stating that
 * the function gives a value which the guard inside it accepts, or produces
 * `void`. It stands only as a `Function`'s `resultGuard`. Make one with
 * {@link OptionalGuard.of}.
 *
 * As a value, it is the pickle `core.flan.ast.OptionalGuard@1 { guard,
 * span? }`, whose `guard` is a `VarRef` (see the manual's page on Flan AST
 * types).
 */
export class OptionalGuard extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {VarRef} The guard which a result that is a value must pass. */
  #guard;

  /**
   * Constructs an instance. Use {@link OptionalGuard.of} rather than calling
   * this directly.
   *
   * @param {VarRef} guard The guard which a result that is a value must pass.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(guard, span = null) {
    if (!(guard instanceof FabricPickle)
        || (/** @type {*} */ (guard).kind !== 'varRef')) {
      throw FlanArgError.mustBe('guard', 'VarRef');
    }

    const theSpan = AstPayload.spanOf(span);

    super(OptionalGuard.TAG, AstPayload.payload([['guard', guard]], theSpan));

    this.#guard = guard;
    this.#span  = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {VarRef} The guard which a result that is a value must pass. */
  get guard() {
    return this.#guard;
  }

  /** @returns {'optionalGuard'} The kind of node this is. */
  get kind() {
    return 'optionalGuard';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('OptionalGuard');

  /**
   * Makes a pickle.
   *
   * @param {VarRef} guard The guard which a result that is a value must pass.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {OptionalGuard} The instance.
   */
  static of(guard, span = null) {
    return new OptionalGuard(guard, span);
  }

  static {
    Object.freeze(this);
  }
}
