/** @typedef {import('./SkeletonUtil.js').TypeArgShape} TypeArgShape */

/**
 * @typedef {{ className: string, methodNames: ReadonlyArray<string> }}
 *   TypeInherited
 * The methods which a class inherits from one class over it, by name.
 */

/**
 * The facts of a built-in class, as the implementation has them, for the
 * reference to state and to check the class's skeleton against. A method is
 * named as Flan names it: `get length` for a getter, and `op []` for an
 * operator's.
 */
export class BuiltInClass {
  /** @type {string} The class's name. */
  #name;

  /** @type {?string} The superclass's name, or `null` for the root. */
  #superclassName;

  /** @type {ReadonlyArray<string>} The subclasses' names, sorted. */
  #subclassNames;

  /** @type {boolean} Whether just the built-in classes may extend it. */
  #isSealed;

  /** @type {boolean} Whether a class statement may extend it. */
  #isExtendable;

  /** @type {boolean} Whether `new` makes instances of it. */
  #isConstructable;

  /** @type {boolean} Whether its name is in the universal prelude. */
  #isInPrelude;

  /**
   * @type {ReadonlyMap<string, TypeArgShape>} The arguments of each method
   * which the class itself defines, by the method's name.
   */
  #methods;

  /**
   * @type {ReadonlyArray<TypeInherited>} The methods it inherits, the nearest
   * class's first, with none of a class which it inherits nothing from.
   */
  #inherited;

  /**
   * Constructs an instance.
   *
   * @param {{ name: string, superclassName: ?string,
   *   subclassNames: Array<string>, isSealed: boolean, isExtendable: boolean,
   *   isConstructable: boolean, isInPrelude: boolean,
   *   methods: Map<string, TypeArgShape>,
   *   inherited: Array<TypeInherited> }} fields What is so of it (see the
   *   fields).
   */
  constructor(fields) {
    this.#name            = fields.name;
    this.#superclassName  = fields.superclassName;
    this.#subclassNames   = Object.freeze([...fields.subclassNames].sort());
    this.#isSealed        = fields.isSealed;
    this.#isExtendable    = fields.isExtendable;
    this.#isConstructable = fields.isConstructable;
    this.#isInPrelude     = fields.isInPrelude;
    this.#methods         = new Map(fields.methods);
    this.#inherited       = Object.freeze([...fields.inherited]);
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<TypeInherited>} The methods it inherits. */
  get inherited() {
    return this.#inherited;
  }

  /** @returns {boolean} Whether `new` makes instances of it. */
  get isConstructable() {
    return this.#isConstructable;
  }

  /** @returns {boolean} Whether no class extends it, or can. */
  get isFinal() {
    return !(this.#isSealed || this.#isExtendable);
  }

  /** @returns {boolean} Whether its name is in the universal prelude. */
  get isInPrelude() {
    return this.#isInPrelude;
  }

  /** @returns {boolean} Whether just the built-in classes may extend it. */
  get isSealed() {
    return this.#isSealed;
  }

  /**
   * @returns {ReadonlyMap<string, TypeArgShape>} The arguments of each method
   * it defines, by the method's name.
   */
  get methods() {
    return this.#methods;
  }

  /** @returns {string} The class's name. */
  get name() {
    return this.#name;
  }

  /** @returns {ReadonlyArray<string>} The subclasses' names, sorted. */
  get subclassNames() {
    return this.#subclassNames;
  }

  /** @returns {?string} The superclass's name, or `null` for the root. */
  get superclassName() {
    return this.#superclassName;
  }

  static {
    Object.freeze(this);
  }
}
