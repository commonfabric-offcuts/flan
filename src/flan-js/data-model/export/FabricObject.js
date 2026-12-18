import { FlanArgError, FlanRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricIota } from '#x/FabricIota';

/**
 * @typedef {(args: ReadonlyArray<BaseFabricValue>) => ?BaseFabricValue} Caller
 * What calls an object as a call `f(...)` does, by its method `op ()`: given
 * the positional arguments, it makes the call and gives the result, or
 * `null` for `void`.
 */

/**
 * A value of type `object`, per the manual's runtime chapter: a thing
 * associated with an `iota`, which is its identity (an object is equal only
 * to itself). Every object has the getters `iota` and `class`; what else one
 * responds to is a matter of its class (in the manual's sense), and each
 * such class is a subclass of this one, which defines the class's methods as
 * the members of its model protocol, names it as its static `CLASS_NAME`, and
 * holds the class itself, a `FabricClass`, as its static `CLASS`, which `get
 * class` yields. All of them have the one type, `object`, and are ordered
 * among themselves by class first (see {@link #_impl_compare}). An object's
 * name, for the `debug` form and for messages, is its `iota`'s, if that has
 * one.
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
      throw FlanArgError.abstractClass('FabricObject');
    } else if (typeof new.target.CLASS_NAME !== 'string') {
      throw FlanArgError.mustBe('CLASS_NAME', 'string');
    } else if (!(iota instanceof FabricIota)) {
      throw FlanArgError.mustBe('iota', 'FabricIota');
    }

    this.#iota = iota;
  }

  //
  // Instance members
  //

  /**
   * @returns {FabricIota} The `iota` of the object's class, the class which
   * `get class` yields.
   */
  get classIota() {
    const cls = /** @type {FabricObject} */ (this['_model_get class']());

    return cls.#iota;
  }

  /**
   * @override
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
   * Gets what calls this object as a call `f(...)` of it does, by its method
   * `op ()`, or `null` if it has no such method. This class's objects have
   * none; a subclass whose objects may have one overrides this, so that it
   * says what the runtime's call does: a function has one, an object or a
   * class a program defines has one if its class defines it, and a forwarder
   * has every method but those every object has. A built-in method which
   * calls a value it is given (as `map` does) calls it through this (see
   * {@link #callerForArg}).
   *
   * @returns {?Caller} What calls this object, or `null` if it cannot be
   *   called.
   */
  callerElseNull() {
    return null;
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
   * The order of two objects: by their classes' names, as strings are
   * ordered; for two of one name, by their classes' `iota`s; and for two of
   * one class, by their own `iota`s (all of which are ordered by sequence
   * number). Class names are not unique (two classes of one name may be
   * made in different scopes, or by one class statement evaluated twice),
   * hence the classes' `iota`s.
   *
   * @override
   */
  _impl_compare(other) {
    const obj    = /** @type {FabricObject} */ (other);
    const byName = StringUtil.compareStrings(this.className, obj.className);

    if (byName !== 0) {
      return byName;
    }

    const byClass = this.classIota.compare(obj.classIota);

    return (byClass !== 0) ? byClass : this.#iota.compare(obj.#iota);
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

  /**
   * @type {string} The name an anonymous function or class has: what its
   * `get name` yields, and what an anonymous class's own body binds. Its
   * `iota` has no name, so that its written form shows its sequence number.
   */
  static ANONYMOUS_NAME = '(anonymous)';

  /**
   * Gets what calls a method argument which the method calls (as `map` calls
   * the function it is given), as a call `f(...)` of it does: any value
   * which can be called, which is an object with the method `op ()` (see
   * {@link #callerElseNull}). One which cannot is the error a call of it
   * raises, about the argument, so that the method's call places it there.
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {Caller} What calls it.
   * @throws {FlanRuntimeError} Thrown if it cannot be called.
   */
  static callerForArg(method, index, value) {
    // A program's value, so checked: what it is is not known by construction.
    const isObject = (value instanceof FabricObject);
    const caller   = isObject ? value.callerElseNull() : null;

    if (caller !== null) {
      return caller;
    }

    const error = isObject
      ? FlanRuntimeError.objectLacksMethod('call', value.name, null)
      : FlanRuntimeError.notCallable(value.className);

    throw FlanRuntimeError.forArg(error, method, index);
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
