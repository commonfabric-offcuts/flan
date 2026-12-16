import { FabricPickle } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * A `VoidType`, per the manual's page on Flan AST types: the `:: void` result
 * type annotation on a `Function`, stating that the function always produces
 * `void` (a parse-time and AST-validation rule with no runtime check). It
 * stands only as a `Function`'s `resultType`. Make one with
 * {@link VoidType.of}.
 *
 * As a value, it is the pickle `core.flan.ast.VoidType@1 { span? }` (see the
 * manual's page on Flan AST types).
 */
export class VoidType extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link VoidType.of} rather than calling this
   * directly.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(span = null) {
    const theSpan = AstPayload.spanOf(span);

    super(VoidType.TAG, AstPayload.payload([], theSpan));

    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'voidType'} The kind of node this is. */
  get kind() {
    return 'voidType';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VoidType');

  /**
   * Makes a pickle.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VoidType} The instance.
   */
  static of(span = null) {
    return new VoidType(span);
  }

  static {
    Object.freeze(this);
  }
}
