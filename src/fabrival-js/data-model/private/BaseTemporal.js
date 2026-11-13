import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';

/**
 * Abstract base for the temporal types (`epochNsec`, `epochDay`,
 * `durationNsec`, `durationDay`), each of which wraps exactly one integer
 * count and exposes it as the model accessor `.value`. Subclasses supply only
 * their `TYPE_NAME`.
 */
export class BaseTemporal extends BaseFabricValue {
  /** @type {FabricInt} The count. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {FabricInt|bigint} value The count.
   */
  constructor(value) {
    super();

    if (new.target === BaseTemporal) {
      throw FabrivalArgumentError.abstractClass('BaseTemporal');
    }

    if (value instanceof FabricInt) {
      this.#value = value;
    } else if (typeof value === 'bigint') {
      this.#value = new FabricInt(value);
    } else {
      throw FabrivalArgumentError.mustBeOneOf('value', ['FabricInt', 'bigint']);
    }
  }

  /** @returns {bigint} The count. */
  get value() {
    return this.#value.value;
  }

  /** @override */
  _impl_equals(other) {
    return this.value === other.value;
  }

  /** @returns {FabricInt} The model accessor `.value`: the count. */
  get _model_value() {
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}
