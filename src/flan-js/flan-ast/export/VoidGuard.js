import { FabricPickle } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * A `VoidGuard`, per the manual's page on Flan AST types: the `:: void` result
 * guard on a `Function`, stating that the function always produces `void` (a
 * parse-time and AST-validation rule with no runtime check). It stands only as
 * a `Function`'s `resultGuard`. Make one with {@link VoidGuard.of}.
 *
 * As a value, it is the pickle `core.flan.ast.VoidGuard@1 { span? }` (see the
 * manual's page on Flan AST types).
 */
export class VoidGuard extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link VoidGuard.of} rather than calling this
   * directly.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(span = null) {
    const theSpan = AstPayload.spanOf(span);

    super(VoidGuard.TAG, AstPayload.payload([], theSpan));

    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'voidGuard'} The kind of node this is. */
  get kind() {
    return 'voidGuard';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VoidGuard');

  /**
   * Makes a pickle.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VoidGuard} The instance.
   */
  static of(span = null) {
    return new VoidGuard(span);
  }

  static {
    Object.freeze(this);
  }
}
