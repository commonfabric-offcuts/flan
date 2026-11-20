import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `float`: an IEEE 754 64-bit floating-point number,
 * held as a JS `number`, including the non-finite values.
 */
export class FabricFloat extends BaseFabricValue {
  /** @type {number} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {number} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'number') {
      throw FabrivalArgumentError.mustBe('value', 'number');
    }

    this.#value = value;
  }

  //
  // Instance members
  //

  /** @returns {number} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return Object.is(this.#value, other.value);
  }

  /**
   * @override
   * @param {BaseFabricValue} other The value to compare with, a `float`.
   * @returns {boolean} `true` iff the two are equal per IEEE 754: `nan` is
   *   equal to nothing, itself included, and `-0.` is equal to `0.`.
   */
  _impl_equalsIntraType(other) {
    const { value } = /** @type {FabricFloat} */ (other);

    return this.#value === value;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'float';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
