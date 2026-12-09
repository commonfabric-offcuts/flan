import { FabricPickle } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * A `Super`, per the manual's page on Flan AST types: the target of a call
 * of a superclass's method, `super.<name>` or `super.<name>(<args>)` in a
 * class's code: the object (or, in static code, the class) whose code it is,
 * seen through the superclass, so that the call is of the superclass's
 * method with `this` unchanged. It stands only as the target of a `Call` or
 * an `Apply` (which `ClassChecks` checks). Make one with {@link Super.of}.
 *
 * As a value, it is the pickle `core.flan.ast.Super@1 { span? }` (see the
 * manual's page on Flan AST types).
 */
export class Super extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link Super.of} rather than calling this
   * directly.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(span = null) {
    const theSpan = AstPayload.spanOf(span);

    super(Super.TAG, AstPayload.payload([], theSpan));

    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'super'} The kind of node this is. */
  get kind() {
    return 'super';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Super');

  /**
   * Makes a pickle.
   *
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Super} The instance.
   */
  static of(span = null) {
    return new Super(span);
  }

  static {
    Object.freeze(this);
  }
}
