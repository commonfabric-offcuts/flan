import { FabricUserClass, FabricUserObject } from '@this/data-model';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/data-model').FabricClass} FabricClass */

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */

/**
 * What a call on `super` (in a class's code) calls
 * its method on: the object (or, in static code, the class) the code is
 * running for, `this`, seen through the superclass of the class whose code
 * it is. The method of a name is the superclass's for `this`: the method of
 * the superclass's table, in the object's part of the class which defines
 * it, for an object; and the superclass's static method, bound to the
 * class, for a class. (The methods every value has are `this`'s own, which
 * `MethodCaller` calls on `this` itself, and `super(<args>)` is the
 * superclass's construction, which `SuperTargetExec`'s caller handles.)
 *
 * It is no value of a program's: one is made for each call on `super`, as
 * its receiver, and is gone once the call is made.
 */
export class SuperReceiver {
  /** @type {BaseFabricValue} What `this` is. */
  #self;

  /** @type {FabricClass} The superclass. */
  #superclass;

  /**
   * Constructs an instance.
   *
   * @param {BaseFabricValue} self What `this` is: an object, or a class.
   * @param {FabricClass} superclass The superclass of the class whose code
   *   makes the call.
   */
  constructor(self, superclass) {
    this.#self       = self;
    this.#superclass = superclass;
    Object.freeze(this);
  }

  /** @returns {BaseFabricValue} What `this` is: an object, or a class. */
  get self() {
    return this.#self;
  }

  /** @returns {FabricClass} The superclass. */
  get superclass() {
    return this.#superclass;
  }

  /**
   * Gets the superclass's method for `this` (see the class's doc), by name.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to `this`, or `null` if the
   *   superclass has none of the name.
   */
  methodElseNull(name) {
    const self       = this.#self;
    const superclass = this.#superclass;

    if (self instanceof FabricUserObject) {
      // Through the object's own method table, so that an object which is
      // not ready is refused (see `FabricUserObject`).
      return self.superMethodElseNull(superclass, name);
    } else if (!(superclass instanceof FabricUserClass)) {
      // `Object`, which has no methods of a class statement's.
      return null;
    } else if (self instanceof FabricUserClass) {
      return superclass.staticMethodsFor(self).get(name) ?? null;
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
