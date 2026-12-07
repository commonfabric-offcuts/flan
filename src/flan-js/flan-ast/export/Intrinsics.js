import { FabricNull, FabricPickle } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * The intrinsics object of a parsed program or expression, per the manual's
 * page on Flan AST types: what the forms which parse to calls of an intrinsic
 * (the comparison, arithmetic, and bitwise operators, and the pickle, array,
 * and record literals with expressions in them)
 * call their methods on. It holds nothing, and has no span (the `Call` it is
 * the target of has one), so there is one instance, which
 * {@link Intrinsics.of} returns. Evaluating it gives the intrinsics object
 * itself, without consulting the environment.
 *
 * As a value, it is the pickle `core.flan.ast.Intrinsics@1(null)` (see the
 * manual's page on Flan AST types).
 */
export class Intrinsics extends FabricPickle {
  /**
   * Constructs an instance. Use {@link Intrinsics.of} rather than calling
   * this directly.
   */
  constructor() {
    super(Intrinsics.TAG, FabricNull.INSTANCE);
  }

  //
  // Instance members
  //

  /** @returns {'intrinsics'} The kind of node this is. */
  get kind() {
    return 'intrinsics';
  }

  /** @returns {null} The span, which this kind of node never has. */
  get span() {
    return null;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word of the coercion operator, `x as T`, which parses
   * to a call of the intrinsics object's method `infix as`. It is reserved.
   */
  static AS_KEYWORD = 'as';

  /**
   * @type {string} The name of the method on the intrinsics object which the
   * coercion operator calls.
   */
  static AS_METHOD = 'infix as';

  /**
   * @type {string} The word of the instance-test operator, `x instanceof C`,
   * which parses to a call of the intrinsics object's method
   * `infix instanceof`. It is reserved.
   */
  static INSTANCEOF_KEYWORD = 'instanceof';

  /**
   * @type {string} The name of the method on the intrinsics object which the
   * instance-test operator calls.
   */
  static INSTANCEOF_METHOD = 'infix instanceof';

  /**
   * @type {ReadonlyArray<string>} The binary operators written as words:
   * `as` and `instanceof`. Each is reserved, and none can begin an operand.
   */
  static WORD_OPERATORS = Object.freeze(['as', 'instanceof']);

  /**
   * @type {string} The name of the method on the intrinsics object which a
   * template calls, with its literal pieces and the records of its holes.
   */
  static INTERPOLATE_METHOD = 'interpolate';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Intrinsics');

  /** @type {Intrinsics} The instance. */
  static #INSTANCE = new Intrinsics();

  /**
   * Gets the instance, which is the same every time.
   *
   * @returns {Intrinsics} The instance.
   */
  static of() {
    return Intrinsics.#INSTANCE;
  }

  static {
    Object.freeze(this);
  }
}
