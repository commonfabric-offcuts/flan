import { FlanArgError, FlanInternalError, FlanRuntimeError }
  from '@this/error';

import { FabricBoolean } from '#x/FabricBoolean';
import { FabricIota } from '#x/FabricIota';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';
import { IotaFactory } from '#x/IotaFactory';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/**
 * A class, per the manual's runtime chapter: an object which is the class of
 * values, which `.class` yields; every value has one. Its own class is
 * `Class`, the class of classes, which is its own class. Every class but
 * `Any`, the root, has a superclass. Under `Any` are the two abstract
 * classes `Value` (the classes of the data types, whose values are compared
 * by their contents) and `Object` (the classes of identity-bearing values:
 * `Iota` and the object classes).
 *
 * The built-in classes are made once and shared by every vat: each takes a
 * negative sequence number from {@link IotaFactory.makeShared} (see
 * "Built-in objects' sequence numbers" in
 * `docs/development/implementation-notes.md`). A class of objects is made
 * with {@link FabricClass.define} by the JS class of its objects, as that
 * class's static `CLASS`. The class of each data type's values, and of
 * `iota`s, is made here, and registered with `BaseFabricValue` by type name
 * (whose `get class` finds it there), since this module cannot import every
 * value class.
 *
 * Every class but a metaclass has a **metaclass**, a class of its own of
 * which it is the one instance (its `.class`), as in Smalltalk-80: the
 * metaclass of `C` is named `metaclass C`, and its superclass is the metaclass
 * of `C`'s superclass, or `Class` for the root's. A metaclass is itself a
 * class, of the class `Class`, and has no metaclass. A built-in class's
 * metaclass reserves its shared negative `iota` from
 * {@link IotaFactory.makeShared} when the class is constructed (so no program
 * action can advance the shared counter), while the metaclass object itself is
 * made lazily when first asked for; a user-defined class's is made with the
 * class, with an `iota` from the vat which made the class.
 */
export class FabricClass extends FabricObject {
  /** @type {string} The class's name. */
  #className;

  /** @type {?FabricClass} The superclass, or `null` for the root. */
  #superclass;

  /**
   * @type {boolean} Whether this built-in class is sealed (its subclasses are
   * built-in classes alone, not user-defined classes).
   */
  #sealed = false;

  /**
   * @type {?FabricClass} The metaclass, or `null` if it is not made yet (a
   * built-in class's), or for a metaclass, which has none.
   */
  #metaclass = null;

  /**
   * @type {?FabricIota} The shared `iota` reserved for a built-in class's
   * lazy metaclass when the class was made, or `null` once the metaclass is
   * made (or for a metaclass or user-defined class).
   */
  #metaclassIota = null;

  /**
   * @type {?FabricClass} For a metaclass, its one instance, the class whose
   * metaclass it is; `null` for any other class.
   */
  #instance = null;

  /**
   * Constructs an instance. Classes are made only by this class's statics
   * and {@link FabricClass.define}, and as a user-defined class's by its
   * own (`FabricUserClass`).
   *
   * @param {FabricIota} iota The class's `iota`, whose name is the class's.
   * @param {string} className The class's name.
   * @param {?FabricClass} superclass The superclass, or `null` for the root.
   * @param {?(FabricIota|FabricClass)} [metaclass] The class's metaclass,
   *   made already (a user-defined class's, which makes its own; see
   *   `FabricUserClass`), whose one instance this becomes; or the `iota` of
   *   the class's metaclass, to make a plain one now; or `null` to make one
   *   when it is first asked for (a built-in class's).
   */
  constructor(iota, className, superclass, metaclass = null) {
    super(iota);

    this.#className  = className;
    this.#superclass = superclass;

    if (metaclass instanceof FabricClass) {
      metaclass.#instance = this;
      this.#metaclass     = metaclass;
    } else if (metaclass !== null) {
      this.#metaclass = FabricClass.#metaclassFor(this, metaclass);
    }
  }

  //
  // Instance members
  //

  /** @returns {string} The class's name, as a plain JS string. */
  get classNameString() {
    return this.#className;
  }

  /**
   * @override
   * @returns {string} The name of this class's class: its metaclass's, or
   * `Class` for a metaclass.
   */
  get className() {
    return FabricClass.classOf(this).#className;
  }

  /** @returns {boolean} Whether this class is a metaclass. */
  get isMetaclass() {
    return this.#instance !== null;
  }

  /**
   * @returns {boolean} Whether this built-in class is sealed (only built-in
   * subclasses may extend it).
   */
  get isSealed() {
    return this.#sealed;
  }

  /**
   * @returns {?FabricClass} For a metaclass, its one instance, the class
   * whose metaclass it is; `null` for any other class.
   */
  get metaclassInstance() {
    return this.#instance;
  }

  /**
   * @returns {FabricClass} This class's metaclass, of which it is the one
   * instance. A metaclass has none.
   */
  get metaclass() {
    if (this.#metaclass === null) {
      if (this.#instance !== null) {
        throw FlanInternalError.unexpectedState('a metaclass has no metaclass');
      } else if (this.#metaclassIota === null) {
        throw FlanInternalError.unexpectedState(
          `no metaclass \`iota\` for class \`${this.#className}\``);
      }

      const iota = this.#metaclassIota;

      this.#metaclassIota = null;
      this.#metaclass     = FabricClass.#metaclassFor(this, iota);
    }

    return this.#metaclass;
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
   * @override
   * @returns {FabricClass} The model method `get class`: this class's class,
   * its metaclass, or `Class` for a metaclass.
   */
  ['_model_get class']() {
    return FabricClass.classOf(this);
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
   * The model method `op as from`, the class's side of the coercion
   * operator (`x as C`, by the coercion protocol, calls this on `C` with
   * `x`): the value converted to this class, or `void` for no answer. Every
   * class has the method, and this default gives no answer; a class a
   * program defines may override it with a static method (see
   * `BaseFabricValue.isDefaultMethod()`).
   *
   * @param {BaseFabricValue} value_unused The value to convert.
   * @returns {?BaseFabricValue} `null`, which is to say `void`.
   */
  ['_model_op as from'](value_unused) {
    return null;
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

  /**
   * The model method `accepts`, of the guard protocol: whether this class, as
   * a guard, accepts the item. A class accepts its instances: the answer is
   * that of its method `op instanceof from`, so that `C.accepts(x)` and
   * `x instanceof C` always agree.
   *
   * @param {BaseFabricValue} item The item.
   * @returns {FabricBoolean} The answer.
   */
  _model_accepts(item) {
    return this['_model_op instanceof from'](item);
  }

  /**
   * The model method `assertAccepts`, of the guard protocol: throws an error
   * if this class, as a guard, does not accept the item, as its method
   * `accepts` says.
   *
   * @param {BaseFabricValue} item The item.
   * @returns {null} `null`, which is to say `void`.
   * @throws {FlanRuntimeError} Thrown if the item is not accepted.
   */
  _model_assertAccepts(item) {
    if (this._model_accepts(item) !== FabricBoolean.TRUE) {
      throw FlanRuntimeError.notAccepted(this.#className, item.className);
    }

    return null;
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

  /** @type {FabricClass} The root class, `Any`. */
  static ANY = FabricClass.#makeBuiltIn('Any', null, true);

  /**
   * @type {FabricClass} The abstract class of the values without identity,
   * `Value`, whose classes are the data types'.
   */
  static VALUE = FabricClass.#makeBuiltIn('Value', FabricClass.ANY, true);

  /**
   * @type {FabricClass} The abstract class of the objects (the
   * identity-bearing values which have an `iota` of their own), `Object`.
   */
  static OBJECT = FabricClass.#makeBuiltIn('Object', FabricClass.ANY);

  /** @type {FabricClass} The class of classes, `Class`. */
  static CLASS = FabricClass.#makeBuiltIn('Class', FabricClass.OBJECT);

  /**
   * @type {ReadonlyArray<[string, string]>} The classes of the values which
   * are not objects: for each, the type name and the class's name. All but
   * `Iota` are under `Value`; `Iota` is directly under `Any`, beside `Value`
   * and `Object`.
   */
  static #TYPE_CLASSES = Object.freeze([
    ['array',     'Array'],
    ['blob',      'Blob'],
    ['boolean',   'Boolean'],
    ['float',     'Float'],
    ['hash',      'Hash'],
    ['int',       'Int'],
    ['null',      'Null'],
    ['pickle',    'Pickle'],
    ['quant',     'Quant'],
    ['record',    'Record'],
    ['string',    'String'],
    ['symbol',    'Symbol'],
    ['undefined', 'Undefined'],
    ['iota',      'Iota'],
    ['message',   'Message']
  ]);

  /**
   * @type {Map<string, FabricClass>} The classes of the values which are not
   * objects, by class name.
   */
  static #typeClassesByName = new Map();

  /**
   * @returns {Array<FabricClass>} The classes of the values which are not
   * objects (the data types' and `Iota`).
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
    if (value instanceof FabricClass) {
      // A class's class is its metaclass; a metaclass's is `Class`.
      return (value.#instance === null) ? value.metaclass : FabricClass.CLASS;
    } else if (value instanceof FabricObject) {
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
   * Makes a built-in class, for the JS class of its objects to hold as its
   * static `CLASS`.
   *
   * @param {string} className The class's name.
   * @param {FabricClass} [superclass] The superclass (default `Object`).
   * @param {{ sealed?: boolean }} [options] Options: `sealed` (`true` for a
   *   built-in class that has built-in subclasses but cannot be extended by
   *   user code; default `false`).
   * @returns {FabricClass} The class.
   */
  static define(className, superclass = FabricClass.OBJECT, options = {}) {
    if (typeof className !== 'string') {
      throw FlanArgError.mustBe('className', 'string');
    } else if (!(superclass instanceof FabricClass)) {
      throw FlanArgError.mustBe('superclass', 'FabricClass');
    } else if ((typeof options !== 'object') || (options === null)) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const { sealed = false } = options;

    if (typeof sealed !== 'boolean') {
      throw FlanArgError.mustBe('sealed', 'boolean');
    }

    return FabricClass.#makeBuiltIn(className, superclass, sealed);
  }

  /**
   * Gets the name of a class's metaclass: `metaclass`, then a space, then the
   * class's name (a prefix, as other made names have one: `get x`, `op +`).
   *
   * @param {string} className The class's name.
   * @returns {string} The metaclass's name.
   */
  static metaclassNameOf(className) {
    return `metaclass ${className}`;
  }

  /**
   * Makes a built-in class and reserves its metaclass's shared `iota` up
   * front, so that all built-in class and metaclass numbers are settled at
   * module load while the metaclass object itself is still created lazily.
   *
   * @param {string} className The class's name.
   * @param {?FabricClass} superclass The superclass, or `null` for the root.
   * @param {boolean} [sealed] Whether the class is sealed (default `false`).
   * @returns {FabricClass} The class.
   */
  static #makeBuiltIn(className, superclass, sealed = false) {
    const cls = new FabricClass(
      IotaFactory.makeShared(className), className, superclass);

    cls.#sealed        = sealed;
    cls.#metaclassIota = IotaFactory.makeShared(
      FabricClass.metaclassNameOf(className));

    return cls;
  }

  /**
   * Makes a class's metaclass.
   *
   * @param {FabricClass} cls The class.
   * @param {FabricIota} iota The metaclass's `iota`.
   * @returns {FabricClass} The metaclass.
   */
  static #metaclassFor(cls, iota) {
    const superclass = cls.#superclass;
    const meta       = new FabricClass(iota,
      FabricClass.metaclassNameOf(cls.#className),
      (superclass === null) ? FabricClass.CLASS : superclass.metaclass);

    meta.#instance = cls;

    return meta;
  }


  static {
    for (const [typeName, className] of FabricClass.#TYPE_CLASSES) {
      const superclass =
        (typeName === 'iota') ? FabricClass.ANY : FabricClass.VALUE;
      const cls = FabricClass.#makeBuiltIn(className, superclass);

      FabricClass.#typeClassesByName.set(className, cls);
      this._prot_registerTypeClass(typeName, cls);
    }

    this._prot_variadic('op new');
    this._prot_keywordArgs('op new', null);
    this._prot_defaultMethod('op as from');
    Object.freeze(this);
  }
}
