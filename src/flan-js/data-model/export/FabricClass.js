import { FlanArgError, FlanRuntimeError } from '@this/error';

import { FabricBoolean } from '#x/FabricBoolean';
import { FabricIota } from '#x/FabricIota';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/**
 * A class, per the manual's runtime chapter: an object which is the class of
 * values, which `.class` yields; every value has one. Its own class is
 * `Class`, the class of classes, which is its own class. Every class but
 * `Base`, the root, has a superclass. Under `Base` are the two abstract
 * classes `Value` (the classes of the data types, whose values are compared
 * by their contents) and `Object` (the classes of identity-bearing values:
 * `Iota` and the object classes).
 *
 * The built-in classes are made once and shared by every vat, as the
 * intrinsics object is: each has a fixed negative sequence number, after
 * those of the built-in objects (see "Built-in objects' sequence numbers" in
 * `docs/development/implementation-notes.md`). A class of objects is made
 * with {@link FabricClass.define} by the JS class of its objects, as that
 * class's static `CLASS`. The class of each data type's values, and of
 * `iota`s, is made here, and registered with `BaseFabricValue` by type name
 * (whose `get class` finds it there), since this module cannot import every
 * value class.
 */
export class FabricClass extends FabricObject {
  /** @type {string} The class's name. */
  #className;

  /** @type {?FabricClass} The superclass, or `null` for the root. */
  #superclass;

  /**
   * Constructs an instance. Classes are made only by this class's statics
   * and {@link FabricClass.define}.
   *
   * @param {FabricIota} iota The class's `iota`, whose name is the class's.
   * @param {string} className The class's name.
   * @param {?FabricClass} superclass The superclass, or `null` for the root.
   */
  constructor(iota, className, superclass) {
    super(iota);

    this.#className  = className;
    this.#superclass = superclass;
  }

  //
  // Instance members
  //

  /** @returns {string} The class's name, as a plain JS string. */
  get classNameString() {
    return this.#className;
  }

  /** @returns {?FabricClass} The superclass, or `null` for the root. */
  get superclass() {
    return this.#superclass;
  }

  /**
   * Indicates whether a value is an instance of this class: whether its
   * class is this one or a class under it.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {boolean} The answer.
   */
  isInstance(value) {
    /** @type {?FabricClass} */
    let cls = FabricClass.classOf(value);

    while (cls !== null) {
      if (cls === this) {
        return true;
      }

      cls = cls.#superclass;
    }

    return false;
  }

  /**
   * @returns {FabricSymbol} The model method `get name`: the class's name, as
   * a `symbol`.
   */
  ['_model_get name']() {
    return new FabricSymbol(this.#className);
  }

  /**
   * @returns {?FabricClass} The model method `get superclass`: the
   * superclass, or `void` for the root.
   */
  ['_model_get superclass']() {
    return this.#superclass;
  }

  /**
   * The model method `op new`, which `new <class>(<args>)` calls: makes an
   * instance of this class from the arguments, by the constructor registered
   * for it ({@link FabricClass.registerConstructor}). A class with none
   * (an abstract class, a data type's class, or a class of objects which
   * only the system makes) is not constructable, which is an error. It
   * takes any arguments and any keyword arguments, which the constructor
   * checks.
   *
   * @param {...*} args The positional arguments, and then, if there are
   *   any keyword arguments, a map of them (see
   *   `BaseFabricValue.keywordArgsOf()`).
   * @returns {BaseFabricValue} The new instance.
   */
  ['_model_op new'](...args) {
    const construct = FabricClass.#constructors.get(this);

    if (construct === undefined) {
      throw FlanRuntimeError.notConstructable(this.#className);
    }

    const keywords = (args.at(-1) instanceof Map)
      ? /** @type {ReadonlyMap<string, BaseFabricValue>} */ (args.pop())
      : FabricClass.#NO_KEYWORDS;

    return construct(args, keywords);
  }

  /**
   * The model method `op instanceof from`, the class's side of the
   * instance-test operator (`x instanceof C` is
   * `intrinsics."infix instanceof"(x, C)`, which calls this on `C`): whether
   * the value is an instance of this class, that is, whether its class is
   * this one or a class under it.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_op instanceof from'](value) {
    return FabricBoolean.from(this.isInstance(value));
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Class';

  /**
   * @type {Map<FabricClass, (args: Array<BaseFabricValue>,
   *   keywords: ReadonlyMap<string, BaseFabricValue>) => BaseFabricValue>}
   * The constructors of the constructable classes, by class.
   */
  static #constructors = new Map();

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /** @type {FabricClass} The root class, `Base`. */
  static BASE = new FabricClass(new FabricIota(-6n, 'Base'), 'Base', null);

  /**
   * @type {FabricClass} The abstract class of the values without identity,
   * `Value`, whose classes are the data types'.
   */
  static VALUE =
    new FabricClass(new FabricIota(-25n, 'Value'), 'Value', FabricClass.BASE);

  /**
   * @type {FabricClass} The abstract class of the identity-bearing values,
   * `Object`.
   */
  static OBJECT = new FabricClass(
    new FabricIota(-26n, 'Object'), 'Object', FabricClass.BASE);

  /** @type {FabricClass} The class of classes, `Class`. */
  static CLASS = new FabricClass(
    new FabricIota(-7n, 'Class'), 'Class', FabricClass.OBJECT);

  /**
   * @type {ReadonlyArray<[string, string, bigint]>} The classes of the
   * values which are not objects: for each, the type name, the class's name,
   * and its sequence number. All but `Iota` are under `Value`; `Iota` is
   * under `Object`.
   */
  static #TYPE_CLASSES = Object.freeze([
    ['array',     'Array',     -27n],
    ['blob',      'Blob',      -28n],
    ['boolean',   'Boolean',   -29n],
    ['float',     'Float',     -30n],
    ['hash',      'Hash',      -31n],
    ['int',       'Int',       -32n],
    ['null',      'Null',      -33n],
    ['pickle',    'Pickle',    -34n],
    ['quant',     'Quant',     -35n],
    ['record',    'Record',    -36n],
    ['string',    'String',    -37n],
    ['symbol',    'Symbol',    -38n],
    ['undefined', 'Undefined', -39n],
    ['iota',      'Iota',      -40n]
  ]);

  /**
   * @type {Map<string, FabricClass>} The classes of the values which are not
   * objects, by class name.
   */
  static #typeClassesByName = new Map();

  /**
   * @returns {Array<FabricClass>} The classes of the values which are not
   * objects (the data types' and `Iota`), in the order of their sequence
   * numbers.
   */
  static get TYPE_CLASSES() {
    return [...FabricClass.#typeClassesByName.values()];
  }

  /**
   * Gets the class of a value: an object's, its JS class's static `CLASS`;
   * any other value's, the class registered for its type.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricClass} Its class.
   */
  static classOf(value) {
    if (value instanceof FabricObject) {
      // An object of a user-defined class knows its class (`userClass`);
      // any other's is its JS class's static `CLASS`.
      const own = /** @type {{ userClass?: FabricClass }} */ (value).userClass;

      if (own !== undefined) {
        return own;
      }

      const cls = /** @type {{ CLASS?: FabricClass }} */ (value.constructor);

      return /** @type {FabricClass} */ (cls.CLASS);
    }

    return /** @type {FabricClass} */ (
      FabricClass.typeClassOf(value.typeName));
  }

  /**
   * Gets one of the classes of the values which are not objects, by its
   * name.
   *
   * @param {string} className The class's name (`Int`, `Iota`, and so on).
   * @returns {?FabricClass} The class, or `null` if there is none of the
   *   name.
   */
  static typeClassForNameElseNull(className) {
    return FabricClass.#typeClassesByName.get(className) ?? null;
  }

  /**
   * Registers the constructor of a class, which its `op new` calls (see
   * `['_model_op new']`) with the positional arguments and a map of the
   * keyword arguments. The language runtime registers the constructors of
   * the built-in classes which have one (`Error`), since constructing needs
   * the state of the evaluation (the vat's identities, the stack), which this
   * package does not hold. A class's constructor is registered once.
   *
   * @param {FabricClass} cls The class.
   * @param {(args: Array<BaseFabricValue>,
   *   keywords: ReadonlyMap<string, BaseFabricValue>) => BaseFabricValue}
   *   construct The constructor.
   */
  static registerConstructor(cls, construct) {
    if (!(cls instanceof FabricClass)) {
      throw FlanArgError.mustBe('cls', 'FabricClass');
    } else if (typeof construct !== 'function') {
      throw FlanArgError.mustBe('construct', 'function');
    } else if (FabricClass.#constructors.has(cls)) {
      throw FlanArgError.mustBe('cls', 'a class with no constructor yet');
    }

    FabricClass.#constructors.set(cls, construct);
  }

  /**
   * Makes a built-in class whose superclass is `Object`, for the JS class
   * of its objects to hold as its static `CLASS`.
   *
   * @param {string} className The class's name.
   * @param {bigint} sequence The fixed sequence number of its `iota`.
   * @returns {FabricClass} The class.
   */
  static define(className, sequence) {
    if (typeof className !== 'string') {
      throw FlanArgError.mustBe('className', 'string');
    } else if ((typeof sequence !== 'bigint') || (sequence >= 0n)) {
      throw FlanArgError.mustBe('sequence', 'negative bigint');
    }

    return new FabricClass(
      new FabricIota(sequence, className), className, FabricClass.OBJECT);
  }

  static {
    for (const [typeName, className, sequence] of FabricClass.#TYPE_CLASSES) {
      const superclass =
        (typeName === 'iota') ? FabricClass.OBJECT : FabricClass.VALUE;
      const cls = new FabricClass(
        new FabricIota(sequence, className), className, superclass);

      FabricClass.#typeClassesByName.set(className, cls);
      this._prot_registerTypeClass(typeName, cls);
    }

    this._prot_variadic('op new');
    this._prot_keywordArgs('op new', null);
    Object.freeze(this);
  }
}
