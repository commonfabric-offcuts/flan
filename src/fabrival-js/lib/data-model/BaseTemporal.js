import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricInteger } from '#x/data-model/FabricInteger';


/**
 * Abstract base for the temporal types (`epochNsec`, `epochDay`,
 * `durationNsec`, `durationDay`), each of which wraps exactly one integer
 * count and exposes it as the model accessor `.value`. Subclasses supply only
 * their `TYPE_NAME`.
 */
export class BaseTemporal extends BaseFabricValue {
  /** @type {FabricInteger} The count. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {FabricInteger|bigint} value The count.
   */
  constructor(value) {
    super();

    if (new.target === BaseTemporal) {
      throw new TypeError('`BaseTemporal` is abstract.');
    }

    if (value instanceof FabricInteger) {
      this.#value = value;
    } else if (typeof value === 'bigint') {
      this.#value = new FabricInteger(value);
    } else {
      throw new TypeError(`${new.target.name} value must be a \`FabricInteger\` or a \`bigint\`.`);
    }

    Object.freeze(this);
  }

  /** @returns {bigint} The count. */
  get value() {
    return this.#value.value;
  }

  /** @override */
  _impl_equals(other) {
    return this.value === other.value;
  }

  /** @override */
  get _model_value() {
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}
