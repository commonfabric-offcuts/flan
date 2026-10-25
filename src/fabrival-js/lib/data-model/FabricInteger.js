import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabrivalArgumentError } from '#x/error';


/**
 * A `FabricValue` of type `integer`: a whole number of arbitrary size, held
 * as a `bigint`.
 */
export class FabricInteger extends BaseFabricValue {
  /** @type {bigint} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {bigint} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'bigint') {
      throw FabrivalArgumentError.mustBe('value', 'bigint');
    }

    this.#value = value;
  }

  /** @returns {bigint} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'integer';

  /**
   * Constructs an instance from a JS `number` or `bigint`.
   *
   * @param {number|bigint} value The value. A `number` must be an integer.
   * @returns {FabricInteger} The instance.
   */
  static from(value) {
    return new FabricInteger((typeof value === 'bigint') ? value : BigInt(value));
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
