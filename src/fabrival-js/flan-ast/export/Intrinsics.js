import { FabricInstance, FabricNull } from '@this/data-model';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * The intrinsics object of a parsed program or expression, per the manual's
 * page on Flan AST types: what the forms which parse to calls of an intrinsic
 * (the comparison, arithmetic, and bitwise operators, and the instance, array,
 * and record literals with expressions in them)
 * call their methods on. It holds nothing, and has no span (the `Call` it is
 * the target of has one), so there is one instance, which
 * {@link Intrinsics.of} returns. Evaluating it gives the intrinsics object
 * itself, without consulting the environment.
 *
 * As a value, it is the instance `core.flan.ast.Intrinsics@1(null)` (see the
 * manual's page on Flan AST types).
 */
export class Intrinsics extends FabricInstance {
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
