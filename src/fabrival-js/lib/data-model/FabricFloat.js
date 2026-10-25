import { BaseFabricValue } from '#x/data-model/BaseFabricValue';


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
      throw new TypeError('Float value must be a `number`.');
    }

    this.#value = value;
    Object.freeze(this);
  }

  /** @returns {number} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return Object.is(this.#value, other.value);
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
