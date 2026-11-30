import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricIota } from '#x/FabricIota';

/**
 * A value of type `object`, per the manual's runtime chapter: a thing
 * associated with an `iota`, which is its identity (an object is equal only
 * to itself). Every object has the getters `iota` and `class`; what else one
 * responds to is a matter of its class (in the manual's sense), and each
 * such class is a subclass of this one, which defines the class's methods as
 * the members of its model protocol, names it as its static `CLASS_NAME`, and
 * holds the class itself, a `FabricClass`, as its static `CLASS`, which `get
 * class` yields. All of them have the one type: a class is not a type, and
 * `get type` does not tell classes apart. An
 * object's name, for the `debug` form and for messages, is its `iota`'s, if
 * that has one.
 *
 * This class is abstract: an object is always of some class which is a
 * subclass of it.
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
    } else if (typeof new.target.CLASS_NAME !== 'string') {
      throw FabrivalArgumentError.mustBe('CLASS_NAME', 'string');
    } else if (!(iota instanceof FabricIota)) {
      throw FabrivalArgumentError.mustBe('iota', 'FabricIota');
    }

    this.#iota = iota;
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The name of this object's class, as a plain JS string:
   * its class's `CLASS_NAME`.
   */
  get className() {
    const cls = /** @type {typeof FabricObject} */ (this.constructor);

    return /** @type {string} */ (cls.CLASS_NAME);
  }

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

  /**
   * An object is equal only to itself. The class is the object's shape: two
   * of different classes are an error.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const that = /** @type {FabricObject} */ (other);

    if (that.className !== this.className) {
      throw FabrivalRuntimeError.cannotCompareClasses(
        this.className, that.className);
    }

    return this.equals(that);
  }

  /**
   * The order of the two objects' `iota`s, with the error of
   * {@link #_impl_equalsIntraType}.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const that = /** @type {FabricObject} */ (other);

    if (that.className !== this.className) {
      throw FabrivalRuntimeError.cannotCompareClasses(
        this.className, that.className);
    }

    return this.compare(that);
  }

  /**
   * @returns {BaseFabricValue} The model method `get class`: the object's
   * class, its JS class's static `CLASS` (a `FabricClass`).
   */
  ['_model_get class']() {
    const cls = /** @type {{ CLASS: BaseFabricValue }} */ (
      /** @type {unknown} */ (this.constructor));

    return cls.CLASS;
  }

  /** @returns {FabricIota} The model method `get iota`: the object's. */
  ['_model_get iota']() {
    return this.#iota;
  }

  //
  // Static members
  //

  /**
   * @type {?string} The name of the class of this class's instances, which
   * is the name of the class `get class` yields. `null` here; each concrete
   * subclass defines it, and its `CLASS`.
   */
  static CLASS_NAME = null;

  /** @override */
  static TYPE_NAME = 'object';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
