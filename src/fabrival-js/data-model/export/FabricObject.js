import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricIota } from '#x/FabricIota';

/**
 * A value of type `object`, per the manual's runtime chapter: a thing
 * associated with an `iota`, which is its identity (an object is equal only
 * to itself). Every object has the getter `iota`; what else one responds to
 * is a matter of what kind of object it is, and each kind is a subclass of
 * this class, which defines that kind's methods as the members of its model
 * protocol. All of them have the one type: a kind is not a type, and
 * `get type` does not tell kinds apart. An object's name, for the `debug`
 * form and for messages, is its `iota`'s, if that has one.
 *
 * This class is abstract: an object is always of some kind.
 */
export class FabricObject extends BaseFabricValue {
  /** @type {FabricIota} The object's `iota`. */
  #iota;

  /**
   * Constructs an instance. Only subclasses may be instantiated.
   *
   * @param {FabricIota} iota The object's `iota`.
   */
  constructor(iota) {
    super();

    if (new.target === FabricObject) {
      throw FabrivalArgumentError.abstractClass('FabricObject');
    } else if (!(iota instanceof FabricIota)) {
      throw FabrivalArgumentError.mustBe('iota', 'FabricIota');
    }

    this.#iota = iota;
  }

  //
  // Instance members
  //

  /** @returns {FabricIota} The object's `iota`. */
  get iota() {
    return this.#iota;
  }

  /**
   * @returns {?string} The name, which is the `iota`'s, or `null` if that
   * has none.
   */
  get name() {
    return this.#iota.name;
  }

  /**
   * Compares this value with another `object` which is not this one: never
   * equal, since an object is equal only to itself.
   *
   * @override
   */
  _impl_equals(other_unused) {
    return false;
  }

  /**
   * The order of the two objects' `iota`s, which is by sequence number.
   *
   * @override
   */
  _impl_compare(other) {
    return this.#iota.compare(/** @type {FabricObject} */ (other).iota);
  }

  /** @returns {FabricIota} The model method `get iota`: the object's. */
  ['_model_get iota']() {
    return this.#iota;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'object';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
