import { BuiltInClass } from './BuiltInClass.js';

/** @typedef {import('./BuiltInClass.js').TypeInherited} TypeInherited */
/** @typedef {import('./SkeletonUtil.js').TypeArgShape} TypeArgShape */

/**
 * A built-in constant whose value has methods beyond those of its class, as
 * each data format has, with the facts of them. No class of Flan's has those
 * methods, so a skeleton declares them in a class which it does not export (see
 * `KindChecker`). A method is named as Flan names it.
 */
export class BuiltInValue {
  /** @type {*} The value, a `BaseFabricValue`. */
  #value;

  /** @type {string} The name of its class. */
  #className;

  /**
   * @type {ReadonlyMap<string, TypeArgShape>} The arguments of each method
   * which its class does not have, by the method's name.
   */
  #methods;

  /**
   * @type {ReadonlyArray<TypeInherited>} The methods which its class does have,
   * by the class which defines them.
   */
  #inherited;

  /**
   * Constructs an instance.
   *
   * @param {{ value: *, className: string,
   *   methods: Map<string, TypeArgShape>,
   *   inherited: Array<TypeInherited> }} fields What is so of it (see the
   *   fields).
   */
  constructor({ value, className, methods, inherited }) {
    this.#value     = value;
    this.#className = className;
    this.#methods   = new Map(methods);
    this.#inherited = Object.freeze([...inherited]);
    Object.freeze(this);
  }

  /** @returns {string} The name of its class. */
  get className() {
    return this.#className;
  }

  /**
   * @returns {ReadonlyMap<string, TypeArgShape>} The arguments of each method
   * which its class does not have, by the method's name.
   */
  get methods() {
    return this.#methods;
  }

  /** @returns {*} The value. */
  get value() {
    return this.#value;
  }

  /**
   * Gets the facts of the class which would have just this value's methods: one
   * under the value's own, which nothing extends, and which `new` makes no
   * instance of.
   *
   * @param {string} name The class's name.
   * @returns {BuiltInClass} The facts.
   */
  asClass(name) {
    return new BuiltInClass({
      name,
      superclassName:  this.#className,
      subclassNames:   [],
      isSealed:        false,
      isExtendable:    false,
      isConstructable: false,
      isInPrelude:     false,
      methods:         new Map(this.#methods),
      inherited:       [...this.#inherited]
    });
  }

  static {
    Object.freeze(this);
  }
}
