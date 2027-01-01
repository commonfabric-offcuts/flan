import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `boolean`. There are exactly two instances,
 * {@link FabricBoolean.TRUE} and {@link FabricBoolean.FALSE}; use
 * {@link FabricBoolean.from} to pick one.
 */
export class FabricBoolean extends BaseFabricValue {
  /** @type {boolean} The value. */
  #value;

  /**
   * Constructs one of the two instances. Throws if both already exist.
   *
   * @param {boolean} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'boolean') {
      throw FlanArgError.mustBe('value', 'boolean');
    } else if ((FabricBoolean.TRUE !== undefined)
        && (FabricBoolean.FALSE !== undefined)) {
      throw FlanArgError.limitedInstances('FabricBoolean', 'FabricBoolean.from()', 2);
    }

    this.#value = value;
  }

  //
  // Instance members
  //

  /** @returns {boolean} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  /**
   * `false` is before `true`.
   *
   * @override
   */
  _impl_compare(other) {
    const { value } = /** @type {FabricBoolean} */ (other);

    return Number(this.#value) - Number(value);
  }

  /**
   * @returns {FabricBoolean} The model method `op !`, which the prefix
   * operator `!` calls: the logical "not" of this value.
   */
  ['_model_op !']() {
    return this.#value ? FabricBoolean.FALSE : FabricBoolean.TRUE;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'boolean';

  /** @type {FabricBoolean} The `true` value. */
  static TRUE = new FabricBoolean(true);

  /** @type {FabricBoolean} The `false` value. */
  static FALSE = new FabricBoolean(false);

  /**
   * Gets the instance for a JS `boolean`.
   *
   * @param {boolean} value The value.
   * @returns {FabricBoolean} The corresponding instance.
   */
  static from(value) {
    if (typeof value !== 'boolean') {
      throw FlanArgError.mustBe('value', 'boolean');
    }

    return value ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  }

  /**
   * Checks that the result of a function given to a method (as to `filter`)
   * is a `boolean`, and gets its JS value.
   *
   * @param {string} name The method name, without the dot.
   * @param {?BaseFabricValue} result The function's result, or `null` for
   *   `void`.
   * @returns {boolean} The result's value.
   * @throws {FlanRuntimeError} Thrown if `result` is not a `boolean`.
   */
  static valueOfFunctionResult(name, result) {
    if (result instanceof FabricBoolean) {
      return result.value;
    }

    const got = (result === null)
      ? '`void`'
      : `a value of class \`${IdentifierUtil.loneNameTextOf(result.className)}\``;

    throw FlanRuntimeError.methodFunctionResult(name, 'a `Boolean`', got);
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
