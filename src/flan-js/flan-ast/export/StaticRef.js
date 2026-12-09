import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `StaticRef`, per the manual's page on Flan AST types: a read of a
 * class's private static state from the class's own code: the value of the
 * static variable, or the static helper function, named {@link #name}, of
 * the class its {@link #target} evaluates to (a reference to `class`, or to
 * the class's name, in the class's body). The parser makes one of a
 * class-side reference, `class.x` or `C.x`, which reaches a static variable
 * or static helper function rather than a method of the class object (and,
 * as the target of a call of `op ()`, of `class.h(...)` which calls a static
 * helper function); where it may stand is `ClassChecks`'s. Make one with
 * {@link StaticRef.of}.
 *
 * As a value, it is the pickle `core.flan.ast.StaticRef@1 { target, name }`
 * (see the manual's page on Flan AST types).
 */
export class StaticRef extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The target, which evaluates to the class. */
  #target;

  /** @type {string} The static variable's or static helper's name. */
  #name;

  /**
   * Constructs an instance. Use {@link StaticRef.of} rather than calling
   * this directly.
   *
   * @param {FlanExpression} target The target, which evaluates to the class.
   * @param {string} name The static variable's or static helper function's
   *   name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(target, name, span = null) {
    if (!AstPayload.isExpression(target)) {
      throw FlanArgError.mustBe('target', AstPayload.EXPRESSION_TYPES);
    } else if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    const theSpan = AstPayload.spanOf(span);

    super(StaticRef.TAG, AstPayload.payload(
      [['target', target], ['name', AstPayload.symbol(name)]], theSpan));

    this.#target = target;
    this.#name   = name;
    this.#span   = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'staticRef'} The kind of node this is. */
  get kind() {
    return 'staticRef';
  }

  /** @returns {string} The static variable's or static helper's name. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {FlanExpression} The target, which evaluates to the class. */
  get target() {
    return this.#target;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('StaticRef');

  /**
   * Makes a pickle.
   *
   * @param {FlanExpression} target The target, which evaluates to the class.
   * @param {string} name The static variable's or static helper function's
   *   name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {StaticRef} The instance.
   */
  static of(target, name, span = null) {
    return new StaticRef(target, name, span);
  }

  static {
    Object.freeze(this);
  }
}
