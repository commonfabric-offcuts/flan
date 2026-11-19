import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';
import { FabricNull } from '#x/FabricNull';
import { FabricString } from '#x/FabricString';

/**
 * A value of type `iota`: the least thing that has identity, per the
 * manual's runtime chapter. It holds a sequence number, which is its
 * identity, and is equal only to itself. It may also have a name, which says
 * what it is the `iota` of and identifies nothing: the `iota` of a built-in
 * object has one, and an `iota` a program makes has none. A vat
 * (`@this/expression`'s `Vat`) makes these, each with a number no other
 * object of the vat has, which is what makes the numbers identify them;
 * nothing here checks that, nor that a name is given to one `iota` only.
 */
export class FabricIota extends BaseFabricValue {
  /** @type {bigint} The sequence number. */
  #sequence;

  /** @type {?string} The name, or `null` if there is none. */
  #name;

  /**
   * Constructs an instance.
   *
   * @param {bigint} sequence The sequence number.
   * @param {?string} [name] The name, or `null` (the default) for none.
   */
  constructor(sequence, name = null) {
    super();

    if (typeof sequence !== 'bigint') {
      throw FabrivalArgumentError.mustBe('sequence', 'bigint');
    } else if ((name !== null) && (typeof name !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('name', ['string', 'null']);
    }

    this.#sequence = sequence;
    this.#name     = name;
  }

  //
  // Instance members
  //

  /** @returns {?string} The name, or `null` if there is none. */
  get name() {
    return this.#name;
  }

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

  /**
   * @returns {FabricString|FabricNull} The model method `get name`: the
   * name, or `null` if there is none.
   */
  ['_model_get name']() {
    return (this.#name === null)
      ? FabricNull.INSTANCE
      : new FabricString(this.#name);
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
