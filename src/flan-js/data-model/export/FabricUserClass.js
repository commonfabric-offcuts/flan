import { FlanArgError } from '@this/error';

import { FabricClass } from '#x/FabricClass';
import { FabricIota } from '#x/FabricIota';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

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
 */
export class FabricUserClass extends FabricClass {
  /** @type {ReadonlyArray<string>} The instance variables' names, in order. */
  #varNames;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {UserConstruct} What `new` does. */
  #construct;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The class's `iota`, from the vat which made it.
   * @param {string} className The class's name.
   * @param {ReadonlyArray<string>} varNames The instance variables' names, in
   *   order.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {UserConstruct} construct What `new` does.
   */
  constructor(iota, className, varNames, isFinal, construct) {
    if (!(iota instanceof FabricIota)) {
      throw FlanArgError.mustBe('iota', 'FabricIota');
    } else if (!Array.isArray(varNames)
        || !varNames.every((n) => (typeof n === 'string'))) {
      throw FlanArgError.mustBe('varNames', 'Array<string>');
    } else if (typeof isFinal !== 'boolean') {
      throw FlanArgError.mustBe('isFinal', 'boolean');
    } else if (typeof construct !== 'function') {
      throw FlanArgError.mustBe('construct', 'function');
    }

    super(iota, className, FabricClass.OBJECT);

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
