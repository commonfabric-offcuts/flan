import { BaseFabricValue } from '#x/data-model/BaseFabricValue';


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
      throw new TypeError('Boolean value must be a `boolean`.');
    } else if ((FabricBoolean.TRUE !== undefined) && (FabricBoolean.FALSE !== undefined)) {
      throw new Error('Use `FabricBoolean.from()`; there are exactly two booleans.');
    }

    this.#value = value;
    Object.freeze(this);
  }

  /** @returns {boolean} The value. */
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
      throw new TypeError('Boolean value must be a `boolean`.');
    }

    return value ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
