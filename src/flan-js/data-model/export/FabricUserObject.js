import { FlanArgError, FlanInternalError, FlanRuntimeError }
  from '@this/error';

import { FabricClass } from '#x/FabricClass';
import { FabricObject } from '#x/FabricObject';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/FabricFunction').FabricFunction} FabricFunction */

/** @typedef {import('#x/FabricObject').Caller} Caller */

/** @typedef {import('#x/FabricIota').FabricIota} FabricIota */

/** @typedef {import('#x/FabricUserClass').FabricUserClass} FabricUserClass */

/** @typedef {import('#x/FabricUserClass').ObjectLevel} ObjectLevel */

/**
 * @typedef {{ readonly value: ?BaseFabricValue }} Slot
 * One instance variable's slot: what it holds (`null` for `void`).
 */

/**
 * @typedef {{
 *   methodElseNull: (name: string) => ?FabricFunction,
 *   superMethodElseNull: (superclass: FabricClass, name: string)
 *     => ?FabricFunction,
 *   stateElseNull: (cls: FabricClass, name: string)
 *     => ?(Slot|FabricFunction)
 * }} MethodTable
 * An object's method table (see `FabricUserObject`): how its methods, those
 * `super.<name>` calls, and its parts' private state read from outside the
 * code which owns it, are found.
 */

/**
 * The method table of an object which is ready: its own methods, and its
 * parts' for `super.<name>`.
 */
class OwnTable {
  /** @type {ReadonlyMap<string, FabricFunction>} The methods, by name. */
  #methods;

  /** @type {?ReadonlyArray<ObjectLevel>} The parts, or `null` for one. */
  #levels;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyMap<string, FabricFunction>} methods The methods, by
   *   name, flattened, each bound to the object.
   * @param {?ReadonlyArray<ObjectLevel>} levels The object's parts, or
   *   `null` for an object of a class with no class of a class statement
   *   over it.
   */
  constructor(methods, levels) {
    this.#methods = methods;
    this.#levels  = levels;
    Object.freeze(this);
  }

  /**
   * Gets a method, by name.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  methodElseNull(name) {
    return this.#methods.get(name) ?? null;
  }

  /**
   * Gets the method `super.<name>` calls: that of the superclass's part
   * which defines the method, as the superclass's method table says.
   *
   * @param {FabricClass} superclass The superclass.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  superMethodElseNull(superclass, name) {
    const levels  = this.#levels;
    const definer = /** @type {*} */ (superclass).methodTable?.get(name);

    if ((levels === null) || (definer === undefined)) {
      // `Object`, or no such method.
      return null;
    }

    for (const level of levels) {
      if (level.cls === definer) {
        return level.methods.get(name) ?? null;
      }
    }

    return null;
  }

  /**
   * Gets a slot, else a helper function, of one of the object's parts, by
   * the class whose part it is and the name.
   *
   * @param {FabricClass} cls The class whose part it is.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the part has neither of the name.
   */
  stateElseNull(cls, name) {
    return FabricUserObject.stateOfElseNull(this.#levels, cls, name);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * The method table of an object which is not ready, one per class: every
 * lookup raises the error which ends the run.
 */
class NotReadyTable {
  /**
   * @type {string} The name of the object's class, or, for the one object of
   * a metaclass (a class), the class's own name.
   */
  #name;

  /** @type {boolean} Whether the object is a class. */
  #isClass;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name of the object's class, or, for a class,
   *   its own name.
   * @param {boolean} isClass Whether the object is a class.
   */
  constructor(name, isClass) {
    this.#name    = name;
    this.#isClass = isClass;
    Object.freeze(this);
  }

  /**
   * Raises the error for a use of an object which is not ready.
   *
   * @returns {never} Never: it throws.
   */
  methodElseNull() {
    throw FlanRuntimeError.objectNotReady(this.#name, this.#isClass);
  }

  /**
   * Raises the error for a use of an object which is not ready.
   *
   * @returns {never} Never: it throws.
   */
  superMethodElseNull() {
    throw FlanRuntimeError.objectNotReady(this.#name, this.#isClass);
  }

  /**
   * Raises the error for a use of an object which is not ready.
   *
   * @returns {never} Never: it throws.
   */
  stateElseNull() {
    throw FlanRuntimeError.objectNotReady(this.#name, this.#isClass);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * An object of a class defined by a program's class statement (see the
 * manual's page on Flan classes): an object, compared by identity as every
 * object is, whose class is its `FabricUserClass`, whose state is its
 * instance variables' slots, and whose methods are its class's, each bound
 * to it. A method is found only after the universal methods every object
 * has (`get class`, `get iota`, the comparisons, and the like), which a
 * class cannot override.
 *
 * An object of a class under another defined by a class statement has a
 * part of each such class (see `FabricUserClass`), whose slots and methods
 * it keeps, for `super.<name>` (a call of a class's method in its own part)
 * and for tools; its own methods are flattened from them.
 *
 * An object is **ready** once its construction is complete, when `new`
 * returns it (see {@link #markReady}); until then, looking up any of its
 * methods, `super.<name>`'s included, raises the error which ends the run
 * (see the manual's classes page, "Readiness"). The lookups go through the
 * object's current method table: until it is ready, a table every lookup in
 * which raises that error, one per class; once ready, the object's own. So
 * readiness costs one field write per object, and no check per call. The
 * methods every value has (`get class`, the comparisons, and the like) are
 * the JS class's own members, found before the table, so a reference to an
 * object which is not ready may still be compared, hashed, and asked its
 * class.
 */
export class FabricUserObject extends FabricObject {
  /** @type {FabricUserClass} The class. */
  #class;

  /** @type {?ReadonlyMap<string, Slot>} The slots, by name, once set. */
  #slots = null;

  /**
   * @type {?ReadonlyArray<ObjectLevel>} The parts of the object, one per
   * class from the topmost one defined by a class statement down to its
   * own, once set; `null` for an object of a class with no such class over
   * it.
   */
  #levels = null;

  /**
   * @type {MethodTable} The object's current method table: the class's
   * not-ready one until the object is ready, then its own (see the class's
   * doc).
   */
  #table;

  /** @type {?MethodTable} The object's own method table, once set up. */
  #ownTable = null;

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
    this.#table = /** @type {*} */ (cls).notReadyTable;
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
    const slots  = this.#slots;
    const levels = this.#levels;

    if (slots === null) {
      return [];
    } else if (levels === null) {
      return [...slots].map(([name, slot]) => [name, slot.value]);
    }

    // Each class's part, from the topmost down; a name which a class under
    // one declares again is written with its class's name before it, in
    // the parts of the classes over that one.
    /** @type {Array<[string, ?BaseFabricValue]>} */
    const result = [];

    for (const [i, level] of levels.entries()) {
      for (const [name, slot] of level.slots) {
        const again = levels.slice(i + 1).some((l) => l.slots.has(name));
        const key   = again
          ? `${FabricUserObject.#partNameOf(level.cls)}.${name}`
          : name;

        result.push([key, slot.value]);
      }
    }

    return result;
  }

  /**
   * @override
   * @returns {boolean} Whether the object is ready: whether its construction
   * is complete (see the class's doc).
   */
  get objectReady() {
    return this.#table === this.#ownTable;
  }

  /**
   * Gets what calls the object, as a call of it does: its method `op ()`,
   * if its class has one. Raises the error which ends the run if the object
   * is not ready.
   *
   * @override
   * @returns {?Caller} What calls it, or `null` if its class has no method
   *   `op ()`.
   */
  callerElseNull() {
    const method = this.methodElseNull('op ()');

    return (method === null) ? null : (args) => method.call(args);
  }

  /**
   * Gets the method `super.<name>` calls on the object, by the superclass
   * of the class whose code makes the call, and the method's name: the
   * method of the superclass's part which defines it (see the class's doc).
   * Raises the error which ends the run if the object is not ready.
   *
   * @param {FabricClass} superclass The superclass.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to this object, or `null`
   *   if there is none.
   */
  superMethodElseNull(superclass, name) {
    return this.#table.superMethodElseNull(superclass, name);
  }

  /**
   * Gets a slot, else a helper function, of one of the object's parts, for a
   * reference to its private state from outside the code which owns it.
   * Raises the error which ends the run if the object is not ready.
   *
   * @param {FabricClass} cls The class whose part it is.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the part has neither of the name.
   */
  guardedStateElseNull(cls, name) {
    return this.#table.stateElseNull(cls, name);
  }

  /**
   * Gets a slot, else a helper function, of one of the object's parts, for
   * the code which owns it, whose reads definite assignment covers: not
   * guarded.
   *
   * @param {FabricClass} cls The class whose part it is.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the part has neither of the name.
   */
  partStateElseNull(cls, name) {
    return FabricUserObject.stateOfElseNull(this.#levels, cls, name);
  }

  /**
   * Gets one of the object's methods, by name. Raises the error which ends
   * the run if the object is not ready.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to this object, or `null`
   *   if the class has none of the name.
   */
  methodElseNull(name) {
    return this.#table.methodElseNull(name);
  }

  /**
   * Marks the object ready, once its construction is complete (as `new`
   * returns it): its own method table replaces the not-ready one.
   */
  markReady() {
    const own = this.#ownTable;

    if (own === null) {
      throw FlanInternalError.unexpectedState('object not set up');
    }

    this.#table = own;
  }

  /**
   * Gives the object its slots and its methods, once, as its construction
   * makes them (before its constructor runs). The methods are found only
   * once the object is ready (see {@link #markReady}).
   *
   * @param {ReadonlyMap<string, Slot>} slots The slots, by name.
   * @param {ReadonlyMap<string, FabricFunction>} methods The methods, by
   *   name, each bound to this object (flattened, of all its parts).
   * @param {?ReadonlyArray<ObjectLevel>} [levels] The object's parts, from
   *   the topmost class's down to its own class's, for an object of a class
   *   under another defined by a class statement; `null` (the default) for
   *   any other.
   */
  setUp(slots, methods, levels = null) {
    if (this.#slots !== null) {
      throw FlanInternalError.unexpectedState('object already set up');
    }

    this.#slots    = slots;
    this.#levels   = levels;
    this.#ownTable = new OwnTable(methods, levels);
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

  /**
   * Makes the not-ready method table of a class (see the class's doc), which
   * the class holds, made with it (see `FabricUserClass`): one naming the
   * class of the objects, or, for a metaclass, whose one object is a class,
   * that class.
   *
   * @param {string} name The name of the objects' class, or, for a
   *   metaclass, of its one instance.
   * @param {boolean} isClass Whether the objects are classes (the class is
   *   a metaclass).
   * @returns {MethodTable} The table.
   */
  static makeNotReadyTable(name, isClass) {
    return new NotReadyTable(name, isClass);
  }

  /**
   * Gets a slot, else a helper function, of one of an object's parts.
   *
   * @param {?ReadonlyArray<ObjectLevel>} levels The object's parts, or
   *   `null` for none.
   * @param {FabricClass} cls The class whose part it is.
   * @param {string} name The name.
   * @returns {?(Slot|FabricFunction)} The slot or function, or `null` if
   *   the part has neither of the name.
   */
  static stateOfElseNull(levels, cls, name) {
    for (const level of levels ?? []) {
      if (level.cls === cls) {
        return level.slots.get(name) ?? level.helpers?.get(name) ?? null;
      }
    }

    return null;
  }

  /**
   * Gets the name a class's part is written with, before a name a class
   * under it declares again (see {@link #stateEntries}): the class's name,
   * or, for a metaclass, its one instance's.
   *
   * @param {FabricClass} cls The class.
   * @returns {string} The name.
   */
  static #partNameOf(cls) {
    return (cls.metaclassInstance ?? cls).classNameString;
  }

  static {
    Object.freeze(this);
  }
}
