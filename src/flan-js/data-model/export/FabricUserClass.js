import { FlanArgError, FlanInternalError, FlanRuntimeError }
  from '@this/error';

import { FabricClass } from '#x/FabricClass';
import { FabricIota } from '#x/FabricIota';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/FabricFunction').FabricFunction} FabricFunction */

/**
 * @typedef {{ readonly value: ?BaseFabricValue }} Slot
 * One static variable's slot: what it holds (`null` for `void`).
 */

/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Slot>,
 *   methods: ReadonlyMap<string, FabricFunction> }} ObjectLevel
 * One class's part of an object of it or of a class under it: the class,
 * the object's slots of the instance variables the class declares, and the
 * class's own methods, each bound to the object.
 */

/**
 * @typedef {(obj: BaseFabricValue) => ObjectLevel} MakeLevel
 * What makes a class's part of an object (see {@link ObjectLevel}), as the
 * making of an object of the class or of a class under it does: opaque
 * here, the language runtime's.
 */

/**
 * @typedef {(receiver: FabricUserClass) => ReadonlyMap<string,
 *   FabricFunction>} StaticMethodsFor
 * What makes a class's own static methods, each bound to a given class as
 * `this`: the class itself, or a class under it which inherits them.
 */

/**
 * @typedef {(args: Array<BaseFabricValue>,
 *   keywords: ReadonlyMap<string, BaseFabricValue>) => BaseFabricValue}
 *   UserConstruct
 * What `new` of a user-defined class does, given the arguments: makes an
 * object of the class, runs its constructor, and gives the object.
 */

/**
 * @typedef {{
 *   methodElseNull: (name: string) => ?FabricFunction,
 *   stateElseNull: (name: string) => ?(Slot|FabricFunction),
 *   superMethodElseNull: (receiver: FabricUserClass, superclass: FabricClass,
 *     name: string) => ?FabricFunction
 * }} StaticTable
 * A class's static table (see `FabricUserClass`): how its static methods,
 * those `super.<name>` calls in its static code, and its private static
 * state, read from outside its static code, are found.
 */

/**
 * The static table of a class which is ready: its own static methods and
 * state.
 */
class OwnStaticTable {
  /** @type {ReadonlyMap<string, FabricFunction>} The static methods. */
  #methods;

  /** @type {ReadonlyMap<string, Slot>} The static variables' slots. */
  #slots;

  /** @type {ReadonlyMap<string, FabricFunction>} The static helpers. */
  #helpers;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyMap<string, FabricFunction>} methods The static methods,
   *   by name, flattened, each bound to the class.
   * @param {ReadonlyMap<string, Slot>} slots The static variables' slots, by
   *   name.
   * @param {ReadonlyMap<string, FabricFunction>} helpers The static helper
   *   functions (and static member classes), by name.
   */
  constructor(methods, slots, helpers) {
    this.#methods = methods;
    this.#slots   = slots;
    this.#helpers = helpers;
    Object.freeze(this);
  }

  /**
   * Gets a static method, by name.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  methodElseNull(name) {
    return this.#methods.get(name) ?? null;
  }

  /**
   * Gets a static variable's slot, else a static helper function, by name.
   *
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   there is neither.
   */
  stateElseNull(name) {
    return this.#slots.get(name) ?? this.#helpers.get(name) ?? null;
  }

  /**
   * Gets the static method `super.<name>` calls in the static code of the
   * class whose table this is: the superclass's, bound to that class.
   *
   * @param {FabricUserClass} receiver The class whose table this is.
   * @param {FabricClass} superclass The superclass.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  superMethodElseNull(receiver, superclass, name) {
    return (superclass instanceof FabricUserClass)
      ? (superclass.staticMethodsFor(receiver).get(name) ?? null)
      : null;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * The static table of a class which is not ready, one per class: every
 * lookup raises the error which ends the run.
 */
class NotReadyStaticTable {
  /** @type {string} The class's name. */
  #className;

  /**
   * Constructs an instance.
   *
   * @param {string} className The class's name.
   */
  constructor(className) {
    this.#className = className;
    Object.freeze(this);
  }

  /**
   * Raises the error for a use of a class which is not ready.
   *
   * @returns {never} Never: it throws.
   */
  methodElseNull() {
    throw FlanRuntimeError.objectNotReady(this.#className, true);
  }

  /**
   * Raises the error for a use of a class which is not ready.
   *
   * @returns {never} Never: it throws.
   */
  stateElseNull() {
    throw FlanRuntimeError.objectNotReady(this.#className, true);
  }

  /**
   * Raises the error for a use of a class which is not ready.
   *
   * @returns {never} Never: it throws.
   */
  superMethodElseNull() {
    throw FlanRuntimeError.objectNotReady(this.#className, true);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * A class defined by a program's class statement (see the manual's page on
 * Flan classes): a class under `Object`, or under another such class (its
 * superclass), whose objects are `FabricUserObject`s, and which knows the
 * names of its instance variables (the state each of its objects has) and
 * how to make an object (`op new`). Its metaclass is made with it. Its own
 * state is its static variables' slots, and its static methods are its own
 * methods, each bound to it, found only after the methods every class has
 * (`get name`, `op new`, and the rest), which a class cannot override.
 *
 * Under a superclass, a class's tables are flat: its objects' methods (see
 * {@link #methodTable}) are those of the superclass's table, which the
 * class's own replace where they have the same name; and its static methods
 * (see {@link #staticMethodsFor}) are the superclass's, each bound to this
 * class, likewise replaced by its own. An object of the class has a part of
 * each class from the topmost one defined by a class statement down to its
 * own (see {@link #levels}), each made by that class's {@link MakeLevel}.
 *
 * A class is **ready** once its static initialization is complete, when its
 * static constructor returns (see {@link #markReady}); a class with no
 * static side is ready as it is made. Until then, looking up any of its
 * static methods, `super.<name>`'s in its static code included, or reading
 * its private static state from outside its own static code, raises the
 * error which ends the run (see the manual's page on initialization). As for
 * an object (see `FabricUserObject`), the lookups go through the class's
 * current static table, swapped once, so readiness costs no check per call;
 * and the methods every class has (`op new`, `op instanceof from`, `get
 * name`, `get superclass`, and the methods every value has) are the JS
 * class's own members, found before the table.
 */
export class FabricUserClass extends FabricClass {
  /** @type {ReadonlyArray<string>} The instance variables' names, in order. */
  #varNames;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {UserConstruct} What `new` does. */
  #construct;

  /**
   * @type {ReadonlyArray<FabricUserClass>} The classes defined by class
   * statements from the topmost one over this one down to this one.
   */
  #levels;

  /**
   * @type {ReadonlyMap<string, FabricUserClass>} The methods of the class's
   * objects, flattened: each name, and the class (this one or one over it)
   * whose method of the name its objects have.
   */
  #methodTable;

  /** @type {?MakeLevel} What makes this class's part of an object. */
  #makeLevel;

  /**
   * @type {ReadonlyMap<string, string>} The methods declared `final` by this
   * class or one over it: each name, and the name of the class which
   * declares it so.
   */
  #finalMethods;

  /**
   * @type {ReadonlyMap<string, string>} The static methods declared `final`
   * by this class or one over it: each name, and the name of the class
   * which declares it so.
   */
  #finalStatics;

  /**
   * @type {?StaticMethodsFor} What makes this class's own static methods for
   * a class which inherits them, once set; `null` if it has none.
   */
  #ownStaticFor = null;

  /**
   * @type {?Map<FabricUserClass, ReadonlyMap<string, FabricFunction>>} The
   * static methods, flattened, made for the classes under this one which
   * inherit them, by class, as each is first asked for.
   */
  #inheritedStatics = null;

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
   * @type {StaticTable} The class's current static table: a not-ready one
   * until the class is ready, then its own (see the class's doc).
   */
  #table;

  /** @type {?StaticTable} The class's own static table, once ready. */
  #ownTable = null;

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
   * @param {FabricClass} [superclass] The superclass: `Object` (the default),
   *   or a class defined by a class statement.
   * @param {ReadonlyArray<string>} [methodNames] The names of the class's own
   *   methods (its objects'); none by default.
   * @param {?MakeLevel} [makeLevel] What makes this class's part of an
   *   object of it or of a class under it; `null` (the default) if none is
   *   ever made of a class under it.
   * @param {?{ finalMethods?: ReadonlyArray<string>,
   *   finalStatics?: ReadonlyArray<string> }} [finals] The names of the
   *   class's own methods and static methods declared `final`, or `null`
   *   (the default) for none. A method a class over it declares `final` is
   *   one the class may not define (see {@link #checkStaticOverrides} for
   *   static methods).
   */
  constructor(iota, className, varNames, isFinal, construct, metaclassIota,
      superclass = FabricClass.OBJECT, methodNames = [], makeLevel = null,
      finals = null) {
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
    } else if ((superclass !== FabricClass.OBJECT)
        && !(superclass instanceof FabricUserClass)) {
      throw FlanArgError.mustBe('superclass',
        '`Object` or a class defined by a class statement');
    } else if (!Array.isArray(methodNames)) {
      throw FlanArgError.mustBe('methodNames', 'Array<string>');
    } else if ((makeLevel !== null) && (typeof makeLevel !== 'function')) {
      throw FlanArgError.mustBe('makeLevel', 'function|null');
    }

    super(iota, className, superclass, metaclassIota);

    const over = (superclass instanceof FabricUserClass) ? superclass : null;
    /** @type {Map<string, FabricUserClass>} */
    const table = new Map((over === null) ? [] : over.#methodTable);

    const overFinals  = (over === null) ? null : over.#finalMethods;
    const overStatics = (over === null) ? null : over.#finalStatics;

    for (const name of methodNames) {
      const finalIn = overFinals?.get(name);

      if (finalIn !== undefined) {
        throw FlanRuntimeError.methodNotOverridable(className, name, finalIn);
      }

      table.set(name, this);
    }

    const finalMethods = new Map(overFinals ?? []);
    const finalStatics = new Map(overStatics ?? []);

    for (const name of finals?.finalMethods ?? []) {
      finalMethods.set(name, className);
    }

    for (const name of finals?.finalStatics ?? []) {
      finalStatics.set(name, className);
    }

    this.#finalMethods = finalMethods;
    this.#finalStatics = finalStatics;

    this.#varNames    = Object.freeze([...varNames]);
    this.#final       = isFinal;
    this.#construct   = construct;
    this.#levels      =
      Object.freeze([...((over === null) ? [] : over.#levels), this]);
    this.#methodTable = table;
    this.#makeLevel   = makeLevel;
    this.#table       = new NotReadyStaticTable(className);
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the class is declared `final`. */
  get isFinal() {
    return this.#final;
  }

  /**
   * @returns {ReadonlyArray<FabricUserClass>} The classes whose parts an
   * object of this class has: those defined by class statements, from the
   * topmost one over this one down to this one.
   */
  get levels() {
    return this.#levels;
  }

  /**
   * @returns {ReadonlyMap<string, FabricUserClass>} The methods of the
   * class's objects, flattened: each name, and the class (this one or one
   * over it) whose method of the name its objects have.
   */
  get methodTable() {
    return this.#methodTable;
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
   * @override
   * @returns {boolean} Whether the class is ready: whether its static
   * initialization is complete (see the class's doc).
   */
  get objectReady() {
    return this.#table === this.#ownTable;
  }

  /**
   * Marks the class ready, once its static initialization is complete (as
   * its static constructor returns, or as it is made, if it has no static
   * side): its own static table replaces the not-ready one.
   */
  markReady() {
    if (this.#ownTable !== null) {
      throw FlanInternalError.unexpectedState('class already ready');
    }

    this.#ownTable = new OwnStaticTable(
      this.#methods ?? FabricUserClass.#NO_FUNCTIONS,
      this.#slots ?? FabricUserClass.#NO_SLOTS,
      this.#helpers ?? FabricUserClass.#NO_FUNCTIONS);
    this.#table = this.#ownTable;
  }

  /**
   * Gets one of the class's static variables' slots, else one of its static
   * helper functions, by name, for a reference to its private static state
   * from outside its own static code (see the class's doc). Raises the error
   * which ends the run if the class is not ready.
   *
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the class has neither of the name.
   */
  guardedStateElseNull(name) {
    return this.#table.stateElseNull(name);
  }

  /**
   * Gets the static method `super.<name>` calls in this class's static code
   * (or a class's under it which inherits that code; see
   * {@link #staticMethodsFor}): the superclass's, bound to this class.
   * Raises the error which ends the run if this class is not ready.
   *
   * @param {FabricClass} superclass The superclass of the class whose code
   *   makes the call.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  superMethodElseNull(superclass, name) {
    return this.#table.superMethodElseNull(this, superclass, name);
  }

  /**
   * Makes this class's part of an object of it or of a class under it (see
   * {@link ObjectLevel}).
   *
   * @param {BaseFabricValue} obj The object.
   * @returns {ObjectLevel} The part.
   */
  makeLevel(obj) {
    if (this.#makeLevel === null) {
      throw FlanInternalError.unexpectedState('class makes no levels');
    }

    return this.#makeLevel(obj);
  }

  /**
   * Gets the static methods of this class, flattened, each bound to a given
   * class as `this`: this one (whose own are {@link #methodElseNull}'s), or
   * one under it which inherits them, as `super.<name>` in that class's
   * static code calls them.
   *
   * @param {FabricUserClass} receiver The class to bind them to.
   * @returns {ReadonlyMap<string, FabricFunction>} The methods, by name.
   */
  staticMethodsFor(receiver) {
    if ((receiver === this) && (this.#methods !== null)) {
      return this.#methods;
    }

    this.#inheritedStatics ??= new Map();

    const found = this.#inheritedStatics.get(receiver);

    if (found !== undefined) {
      return found;
    }

    const over   = this.superclass;
    /** @type {Map<string, FabricFunction>} */
    const result = new Map((over instanceof FabricUserClass)
      ? over.staticMethodsFor(receiver)
      : []);

    if (this.#ownStaticFor !== null) {
      for (const [name, method] of this.#ownStaticFor(receiver)) {
        result.set(name, method);
      }
    }

    this.#inheritedStatics.set(receiver, result);
    return result;
  }

  /**
   * Gets one of the class's static methods, by name. Raises the error which
   * ends the run if the class is not ready.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to this class, or `null` if
   *   the class has none of the name.
   */
  methodElseNull(name) {
    return this.#table.methodElseNull(name);
  }

  /**
   * Checks that none of the given static methods, the class's own, is one a
   * class over it declares `final`, as the class's static side is set up.
   *
   * @param {Iterable<string>} names The names of the class's own static
   *   methods.
   */
  checkStaticOverrides(names) {
    const over = this.superclass;

    if (!(over instanceof FabricUserClass)) {
      return;
    }

    for (const name of names) {
      const finalIn = over.#finalStatics.get(name);

      if (finalIn !== undefined) {
        throw FlanRuntimeError.methodNotOverridable(this.classNameString,
          name, finalIn, true);
      }
    }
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
   *   by name, each bound to this class: flattened, those it inherits
   *   included.
   * @param {ReadonlyMap<string, FabricFunction>} [helpers] The static helper
   *   functions, by name, each bound to this class; none (an empty map) by
   *   default.
   * @param {?StaticMethodsFor} [ownFor] What makes this class's own static
   *   methods for a class under it, which inherits them; `null` (the
   *   default) if it has none.
   */
  setUp(slots, methods, helpers = new Map(), ownFor = null) {
    if (this.#slots !== null) {
      throw FlanInternalError.unexpectedState('class already set up');
    }

    this.#slots        = slots;
    this.#methods      = methods;
    this.#helpers      = helpers;
    this.#ownStaticFor = ownFor;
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

  /** @type {ReadonlyMap<string, FabricFunction>} No functions. */
  static #NO_FUNCTIONS = new Map();

  /** @type {ReadonlyMap<string, Slot>} No slots. */
  static #NO_SLOTS = new Map();

  static {
    this._prot_variadic('op new');
    this._prot_keywordArgs('op new', null);
    Object.freeze(this);
  }
}
