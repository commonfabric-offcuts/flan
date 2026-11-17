import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';

/**
 * A value of type `iota`: the least thing that has identity, per the
 * manual's runtime chapter. It holds a sequence number and nothing else, and
 * is equal only to itself. A vat (`@this/expression`'s `Vat`) makes these,
 * each with a number no other object of the vat has, which is what makes the
 * numbers identify them; nothing here checks that.
 */
export class FabricIota extends BaseFabricValue {
  /** @type {bigint} The sequence number. */
  #sequence;

  /**
   * Constructs an instance.
   *
   * @param {bigint} sequence The sequence number.
   */
  constructor(sequence) {
    super();

    if (typeof sequence !== 'bigint') {
      throw FabrivalArgumentError.mustBe('sequence', 'bigint');
    }

    this.#sequence = sequence;
  }

  //
  // Instance members
  //

  /** @returns {bigint} The sequence number. */
  get sequence() {
    return this.#sequence;
  }

  /**
   * Compares this value with another `iota` which is not this one: never
   * equal, since an `iota` is equal only to itself.
   *
   * @override
   */
  _impl_equals(other_unused) {
    return false;
  }

  /** @returns {FabricInt} The model method `get sequence`: the number. */
  ['_model_get sequence']() {
    return new FabricInt(this.#sequence);
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'iota';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
