import { FlanArgError, FlanInternalError } from '@this/error';

import { FabricClass } from '#x/FabricClass';
import { FabricObject } from '#x/FabricObject';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/FabricFunction').FabricFunction} FabricFunction */

/** @typedef {import('#x/FabricIota').FabricIota} FabricIota */

/** @typedef {import('#x/FabricUserClass').FabricUserClass} FabricUserClass */

/**
 * @typedef {{ readonly value: ?BaseFabricValue }} Slot
 * One instance variable's slot: what it holds (`null` for `void`).
 */

/**
 * An object of a class defined by a program's class statement (see the
 * manual's page on Flan classes): an object, compared by identity as every
 * object is, whose class is its `FabricUserClass`, whose state is its
 * instance variables' slots, and whose methods are its class's, each bound
 * to it. A method is found only after the universal methods every object
 * has (`get class`, `get iota`, the comparisons, and the like), which a
 * class cannot override.
 */
export class FabricUserObject extends FabricObject {
  /** @type {FabricUserClass} The class. */
  #class;

  /** @type {?ReadonlyMap<string, Slot>} The slots, by name, once set. */
  #slots = null;

  /** @type {?ReadonlyMap<string, FabricFunction>} The methods, once set. */
  #methods = null;

  /**
   * Constructs an instance, without its slots or methods, which its
   * construction gives it (see {@link #setUp}).
   *
   * @param {FabricIota} iota The object's `iota`, from its vat.
   * @param {FabricUserClass} cls The class.
   */
  constructor(iota, cls) {
    if (!(cls instanceof FabricClass)) {
      throw FlanArgError.mustBe('cls', 'FabricUserClass');
    }

    super(iota);
    this.#class = cls;
  }

  //
  // Instance members
  //

  /**
   * @override
   * @returns {string} The name of the object's class.
   */
  get className() {
    return this.#class.classNameString;
  }

  /**
   * @returns {FabricUserClass} The object's class, for the JS side (as
   * `FabricClass.classOf()` finds it).
   */
  get userClass() {
    return this.#class;
  }

  /**
   * @returns {Array<[string, ?BaseFabricValue]>} The object's state: each
   * instance variable's name and what its slot holds, in the order the class
   * declares them. For tools (the host's `debug` rendering), not for
   * programs, whose view of an object is its methods.
   */
  get stateEntries() {
    const slots = this.#slots;

    return (slots === null)
      ? []
      : [...slots].map(([name, slot]) => [name, slot.value]);
  }

  /**
   * Gets one of the object's methods, by name.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to this object, or `null`
   *   if the class has none of the name.
   */
  methodElseNull(name) {
    return this.#methods?.get(name) ?? null;
  }

  /**
   * Gives the object its slots and its methods, once, as its construction
   * makes them (before its constructor runs, so that a method called from
   * it, once `this` may be used, is found).
   *
   * @param {ReadonlyMap<string, Slot>} slots The slots, by name.
   * @param {ReadonlyMap<string, FabricFunction>} methods The methods, by
   *   name, each bound to this object.
   */
  setUp(slots, methods) {
    if (this.#slots !== null) {
      throw FlanInternalError.unexpectedState('object already set up');
    }

    this.#slots   = slots;
    this.#methods = methods;
  }

  /**
   * @override
   * @returns {BaseFabricValue} The model method `get class`: the object's
   * class.
   */
  ['_model_get class']() {
    return this.#class;
  }

  //
  // Static members
  //

  /**
   * @override
   * @type {string} The nominal name of this JS class's objects' class; each
   * object names its own (see {@link #className}).
   */
  static CLASS_NAME = 'Object';

  static {
    Object.freeze(this);
  }
}
