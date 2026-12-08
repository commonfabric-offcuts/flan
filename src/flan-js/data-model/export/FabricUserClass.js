import { FlanArgError, FlanInternalError } from '@this/error';

import { FabricClass } from '#x/FabricClass';
import { FabricIota } from '#x/FabricIota';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/FabricFunction').FabricFunction} FabricFunction */

/**
 * @typedef {{ readonly value: ?BaseFabricValue }} Slot
 * One static variable's slot: what it holds (`null` for `void`).
 */

/**
 * @typedef {(args: Array<BaseFabricValue>,
 *   keywords: ReadonlyMap<string, BaseFabricValue>) => BaseFabricValue}
 *   UserConstruct
 * What `new` of a user-defined class does, given the arguments: makes an
 * object of the class, runs its constructor, and gives the object.
 */

/**
 * A class defined by a program's class statement (see the manual's page on
 * Flan classes): a class under `Object`, whose objects are
 * `FabricUserObject`s, and which knows the names of its instance variables
 * (the state each of its objects has) and how to make an object (`op new`).
 * Its metaclass is made with it. Its own state is its static variables'
 * slots, and its static methods are its own methods, each bound to it,
 * found only after the methods every class has (`get name`, `op new`, and
 * the rest), which a class cannot override.
 */
export class FabricUserClass extends FabricClass {
  /** @type {ReadonlyArray<string>} The instance variables' names, in order. */
  #varNames;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {UserConstruct} What `new` does. */
  #construct;

  /**
   * @type {?ReadonlyMap<string, Slot>} The static variables' slots, by name,
   * once set.
   */
  #slots = null;

  /**
   * @type {?ReadonlyMap<string, FabricFunction>} The static methods, by name,
   * once set.
   */
  #methods = null;

  /**
   * @type {?ReadonlyMap<string, FabricFunction>} The static helper
   * functions, by name, once set.
   */
  #helpers = null;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The class's `iota`, from the vat which made it.
   * @param {string} className The class's name.
   * @param {ReadonlyArray<string>} varNames The instance variables' names, in
   *   order.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {UserConstruct} construct What `new` does.
   * @param {FabricIota} metaclassIota The `iota` of the class's metaclass,
   *   from the same vat.
   */
  constructor(iota, className, varNames, isFinal, construct, metaclassIota) {
    if (!(iota instanceof FabricIota)) {
      throw FlanArgError.mustBe('iota', 'FabricIota');
    } else if (!(metaclassIota instanceof FabricIota)) {
      throw FlanArgError.mustBe('metaclassIota', 'FabricIota');
    } else if (!Array.isArray(varNames)
        || !varNames.every((n) => (typeof n === 'string'))) {
      throw FlanArgError.mustBe('varNames', 'Array<string>');
    } else if (typeof isFinal !== 'boolean') {
      throw FlanArgError.mustBe('isFinal', 'boolean');
    } else if (typeof construct !== 'function') {
      throw FlanArgError.mustBe('construct', 'function');
    }

    super(iota, className, FabricClass.OBJECT, metaclassIota);

    this.#varNames  = Object.freeze([...varNames]);
    this.#final     = isFinal;
    this.#construct = construct;
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the class is declared `final`. */
  get isFinal() {
    return this.#final;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the class's instance
   * variables, in the order the class declares them.
   */
  get instanceVariableNames() {
    return this.#varNames;
  }

  /**
   * @returns {Array<[string, ?BaseFabricValue]>|undefined} The class's own
   * state, if it has any: each static variable's name and what its slot holds,
   * in the order the class declares them; or `undefined` if it has no static
   * variables. For tools (the host's `debug` rendering, which shows the state
   * of a value which has this), not for programs.
   */
  get stateEntries() {
    const slots = this.#slots;

    return ((slots === null) || (slots.size === 0))
      ? undefined
      : [...slots].map(([name, slot]) => [name, slot.value]);
  }

  /**
   * Gets one of the class's static methods, by name.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to this class, or `null` if
   *   the class has none of the name.
   */
  methodElseNull(name) {
    return this.#methods?.get(name) ?? null;
  }

  /**
   * Gets one of the class's static helper functions, by name: private state
   * of the class, for the class's own code's references to it (see the
   * manual's page on Flan classes), not a method.
   *
   * @param {string} name The function's name.
   * @returns {?FabricFunction} The function, or `null` if the class has
   *   none of the name.
   */
  helperElseNull(name) {
    return this.#helpers?.get(name) ?? null;
  }

  /**
   * Gets one of the class's static variables' slots, by name: private state
   * of the class, for the class's own code's references to it (see the
   * manual's page on Flan classes), not a method.
   *
   * @param {string} name The static variable's name.
   * @returns {?Slot} The slot, or `null` if the class has no static variable
   *   of the name.
   */
  slotElseNull(name) {
    return this.#slots?.get(name) ?? null;
  }

  /**
   * Gives the class its static variables' slots, its static methods, and its
   * static helper functions, once, as its definition makes them (before its
   * static variables' initializers run, so that a static method called from
   * one is found).
   *
   * @param {ReadonlyMap<string, Slot>} slots The static variables' slots, by
   *   name.
   * @param {ReadonlyMap<string, FabricFunction>} methods The static methods,
   *   by name, each bound to this class.
   * @param {ReadonlyMap<string, FabricFunction>} [helpers] The static helper
   *   functions, by name, each bound to this class; none (an empty map) by
   *   default.
   */
  setUp(slots, methods, helpers = new Map()) {
    if (this.#slots !== null) {
      throw FlanInternalError.unexpectedState('class already set up');
    }

    this.#slots   = slots;
    this.#methods = methods;
    this.#helpers = helpers;
  }

  /**
   * The model method `op new`, which `new` desugars to: makes an object of
   * the class and runs its constructor with the arguments.
   *
   * @override
   * @param {...*} args The arguments, keyword arguments (a `Map`) last if
   *   any.
   * @returns {BaseFabricValue} The new object.
   */
  ['_model_op new'](...args) {
    const keywords = (args.at(-1) instanceof Map)
      ? /** @type {ReadonlyMap<string, BaseFabricValue>} */ (args.pop())
      : FabricUserClass.#NO_KEYWORDS;

    return this.#construct(args, keywords);
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  static {
    this._prot_variadic('op new');
    this._prot_keywordArgs('op new', null);
    Object.freeze(this);
  }
}
