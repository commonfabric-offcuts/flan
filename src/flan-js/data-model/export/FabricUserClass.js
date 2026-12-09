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
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Slot>,
 *   helpers: ReadonlyMap<string, FabricFunction|Slot>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: ?(() => void) }} StaticLevel
 * One class's part of a class: of itself, or of a class under it, as an
 * object has a part of each class over its own (see {@link ObjectLevel}):
 * the class whose part it is; its static variables' slots; its static
 * helper functions (and its static member classes' slots) and its own
 * static methods, each bound to the class the part is of (its `this`); and
 * what runs its static constructor on the part, or `null` if it has none.
 */

/**
 * @typedef {(receiver: FabricUserClass) => StaticLevel} MakeStaticLevel
 * What makes a class's part of a class (see {@link StaticLevel}): of the
 * class itself, or of a class under it, given as `receiver`.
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
 *   stateElseNull: (level: FabricUserClass, name: string) =>
 *     ?(Slot|FabricFunction),
 *   superMethodElseNull: (superclass: FabricClass, name: string) =>
 *     ?FabricFunction
 * }} StaticTable
 * A class's static table (see `FabricUserClass`): how its static methods,
 * those `super.<name>` calls in its static code, and its parts' private
 * static state, read from outside its static code, are found.
 */

/**
 * The static table of a class which is ready: its own static methods and
 * state.
 */
class OwnStaticTable {
  /** @type {ReadonlyMap<string, FabricFunction>} The static methods. */
  #methods;

  /**
   * @type {ReadonlyMap<FabricUserClass, StaticLevel>} The class's parts, by
   * the class each is of.
   */
  #parts;

  /**
   * @type {(superclass: FabricClass, name: string) => ?FabricFunction} What
   * finds the static method `super.<name>` calls.
   */
  #superLookup;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyMap<string, FabricFunction>} methods The static methods,
   *   by name, flattened, each bound to the class.
   * @param {ReadonlyMap<FabricUserClass, StaticLevel>} parts The class's
   *   parts, by the class each is of.
   * @param {(superclass: FabricClass, name: string) => ?FabricFunction}
   *   superLookup What finds the static method `super.<name>` calls.
   */
  constructor(methods, parts, superLookup) {
    this.#methods     = methods;
    this.#parts       = parts;
    this.#superLookup = superLookup;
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
   * Gets a static variable's slot, else a static helper function, of one of
   * the class's parts, by name.
   *
   * @param {FabricUserClass} level The class whose part it is.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   there is neither.
   */
  stateElseNull(level, name) {
    const part = this.#parts.get(level);

    return part?.slots.get(name) ?? part?.helpers.get(name) ?? null;
  }

  /**
   * Gets the static method `super.<name>` calls in the static code of a
   * class over (or of) the one whose table this is, run for that one: the
   * method of the superclass's table, of the part of the class whose table
   * this is.
   *
   * @param {FabricClass} superclass The superclass of the class whose code
   *   makes the call.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  superMethodElseNull(superclass, name) {
    return this.#superLookup(superclass, name);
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
 * likewise, by name and the class defining each (see
 * {@link #staticMethodTable}). An object of the class has a part of each
 * class from the topmost one defined by a class statement down to its own
 * (see {@link #levels}), each made by that class's {@link MakeLevel}; and so
 * does the class itself, as the one object of its metaclass: a part of each
 * of those classes (see {@link StaticLevel}), each made by that class's
 * {@link MakeStaticLevel}, holding that class's static variables (so each
 * class has its own copies of those of the classes over it), static helper
 * functions, and static methods, all bound to this class. Its static
 * initialization runs each part's static constructor, from the topmost
 * class down, as an object's construction runs each part's constructor.
 *
 * A class is **ready** once its static initialization is complete, when the
 * last of its parts' static constructors returns (see {@link #markReady}).
 * Until then, looking up any of its static methods, `super.<name>`'s in its
 * static code included, or reading its parts' private static state from
 * outside the static code which owns it, raises the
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
   * @type {ReadonlyMap<string, FabricUserClass>} The class's static methods,
   * flattened: each name, and the class (this one or one over it) whose
   * static method of the name the class has.
   */
  #staticMethodTable;

  /**
   * @type {?MakeStaticLevel} What makes this class's part of a class (of
   * itself, or of a class under it), once set (see {@link #setUp}).
   */
  #makeStaticLevel = null;

  /**
   * @type {?ReadonlyMap<FabricUserClass, StaticLevel>} The class's parts, by
   * the class each is of, once set.
   */
  #parts = null;

  /**
   * @type {?ReadonlyMap<string, FabricFunction>} The static methods, by name,
   * flattened from the parts, once set.
   */
  #methods = null;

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
   *   finalStatics?: ReadonlyArray<string>,
   *   staticMethodNames?: ReadonlyArray<string> }} [finals] The names of the
   *   class's own methods and static methods declared `final`, and of its
   *   own static methods, or `null` (the default) for none. A method or
   *   static method a class over it declares `final` is one the class may
   *   not define.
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

    /** @type {Map<string, FabricUserClass>} */
    const staticTable = new Map((over === null) ? [] : over.#staticMethodTable);

    for (const name of finals?.staticMethodNames ?? []) {
      const finalIn = overStatics?.get(name);

      if (finalIn !== undefined) {
        throw FlanRuntimeError.methodNotOverridable(className, name, finalIn,
          true);
      }

      staticTable.set(name, this);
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
    this.#staticMethodTable = staticTable;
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
    const parts = this.#parts;

    if (parts === null) {
      return undefined;
    }

    // Each class's part, from the topmost down; a name which a class under
    // one declares again is written with its class's name before it, in
    // the parts of the classes over that one (as an object's are).
    const levels = this.#levels;
    /** @type {Array<[string, ?BaseFabricValue]>} */
    const result = [];

    for (const [i, level] of levels.entries()) {
      const part = /** @type {StaticLevel} */ (parts.get(level));

      for (const [name, slot] of part.slots) {
        const again = levels.slice(i + 1).some((l) =>
          /** @type {StaticLevel} */ (parts.get(l)).slots.has(name));
        const key   = again ? `${level.classNameString}.${name}` : name;

        result.push([key, slot.value]);
      }
    }

    return (result.length === 0) ? undefined : result;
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

    const parts = this.#parts ?? FabricUserClass.#NO_PARTS;

    this.#ownTable = new OwnStaticTable(
      this.#methods ?? FabricUserClass.#NO_FUNCTIONS, parts,
      (superclass, name) => {
        if (!(superclass instanceof FabricUserClass)) {
          return null;
        }

        const definer = superclass.#staticMethodTable.get(name);

        return (definer === undefined)
          ? null
          : (parts.get(definer)?.methods.get(name) ?? null);
      });
    this.#table = this.#ownTable;
  }

  /**
   * Gets a static variable's slot, else a static helper function, of one of
   * the class's parts, by name, for a reference to private static state from
   * outside the static code which owns it (see the class's doc). Raises the
   * error which ends the run if the class is not ready.
   *
   * @param {FabricUserClass} level The class whose part it is: this one, or
   *   one over it.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the part has neither of the name.
   */
  guardedStateElseNull(level, name) {
    return this.#table.stateElseNull(level, name);
  }

  /**
   * Gets a static variable's slot, else a static helper function, of one of
   * the class's parts, by name, for the static code which owns it (that of
   * the class whose part it is, run for this class), whose reads definite
   * assignment covers: not guarded.
   *
   * @param {FabricUserClass} level The class whose part it is: this one, or
   *   one over it.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the part has neither of the name.
   */
  partStateElseNull(level, name) {
    const part = this.#parts?.get(level);

    return part?.slots.get(name) ?? part?.helpers.get(name) ?? null;
  }

  /**
   * Gets the static method `super.<name>` calls in the static code of this
   * class, or of a class over it, run for this class: the method of the
   * superclass's table, of this class's part of the class which defines it,
   * so bound to this class. Raises the error which ends the run if this
   * class is not ready.
   *
   * @param {FabricClass} superclass The superclass of the class whose code
   *   makes the call.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  superMethodElseNull(superclass, name) {
    return this.#table.superMethodElseNull(superclass, name);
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
   * Makes this class's part of a class: of itself, or of a class under it,
   * as that class is set up (see {@link #setUp}).
   *
   * @param {FabricUserClass} receiver The class the part is of.
   * @returns {StaticLevel} The part.
   */
  makeStaticLevel(receiver) {
    if (this.#makeStaticLevel === null) {
      throw FlanInternalError.unexpectedState('class not set up');
    }

    return this.#makeStaticLevel(receiver);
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
   * Sets up the class's static side, once, as its definition makes it
   * (before any static constructor runs, so that a static method called from
   * one is found): makes its parts, one of each class from the topmost one
   * defined by a class statement down to this one, each by that class's
   * {@link MakeStaticLevel} (this one's being the one given), and its static
   * methods, flattened from the parts.
   *
   * @param {MakeStaticLevel} makeStaticLevel What makes this class's part of
   *   a class, of itself or of a class under it.
   * @returns {ReadonlyArray<StaticLevel>} The parts, from the topmost class's
   *   down, for their static constructors to be run in that order.
   */
  setUp(makeStaticLevel) {
    if (this.#parts !== null) {
      throw FlanInternalError.unexpectedState('class already set up');
    } else if (typeof makeStaticLevel !== 'function') {
      throw FlanArgError.mustBe('makeStaticLevel', 'function');
    }

    this.#makeStaticLevel = makeStaticLevel;

    /** @type {Map<FabricUserClass, StaticLevel>} */
    const parts = new Map();

    for (const level of this.#levels) {
      parts.set(level, level.makeStaticLevel(this));
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (const [name, definer] of this.#staticMethodTable) {
      methods.set(name, /** @type {FabricFunction} */ (
        /** @type {StaticLevel} */ (parts.get(definer)).methods.get(name)));
    }

    this.#parts   = parts;
    this.#methods = methods;

    return Object.freeze([...parts.values()]);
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

  /** @type {ReadonlyMap<FabricUserClass, StaticLevel>} No parts. */
  static #NO_PARTS = new Map();

  static {
    this._prot_variadic('op new');
    this._prot_keywordArgs('op new', null);
    Object.freeze(this);
  }
}
