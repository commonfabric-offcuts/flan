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
   * Numeric order, with `-0.` before `0.`, and `nan` after every other
   * value, positive infinity included (and equal to itself, as in
   * {@link #_impl_equals}). Based on Java's `Double.compareTo()`, which
   * orders `double`s so (see this package's `README.md`).
   *
   * @override
   */
  _impl_compare(other) {
    const mine      = this.#value;
    const { value } = /** @type {FabricFloat} */ (other);

    if (Object.is(mine, value)) {
      return 0;
    } else if (Number.isNaN(mine)) {
      return 1;
    } else if (Number.isNaN(value)) {
      return -1;
    } else if (mine !== value) {
      return (mine < value) ? -1 : 1;
    }

    // The two zeros.
    return Object.is(mine, -0) ? -1 : 1;
  }

  /**
   * Equality per IEEE 754: `nan` is equal to nothing, itself included, and
   * `-0.` is equal to `0.`.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const { value } = /** @type {FabricFloat} */ (other);

    return this.#value === value;
  }

  /**
   * The order of IEEE 754: `nan` is unordered with every `float`,
   * itself included, and `-0.` is equal to `0.`.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const mine      = this.#value;
    const { value } = /** @type {FabricFloat} */ (other);

    if (mine < value) {
      return -1;
    } else if (mine > value) {
      return 1;
    }

    return (mine === value) ? 0 : NaN;
  }

  /**
   * @returns {FabricFloat} The model method `op +`, which the prefix operator
   * `+` calls: this value itself.
   */
  ['_model_op +']() {
    return this;
  }

  /**
   * @returns {FabricFloat} The model method `op -`, which the prefix operator
   * `-` calls: the negation of this value, as IEEE 754 defines it (flipping
   * the sign, so that `0.` and `-0.` are each the other's negation, as are
   * the infinities, and `nan`'s is `nan`).
   */
  ['_model_op -']() {
    return new FabricFloat(-this.#value);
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
