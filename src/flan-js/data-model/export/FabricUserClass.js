import { FlanArgError, FlanInternalError, FlanRuntimeError }
  from '@this/error';

import { FabricClass } from '#x/FabricClass';
import { FabricIota } from '#x/FabricIota';
import { FabricUserObject } from '#x/FabricUserObject';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/FabricFunction').FabricFunction} FabricFunction */

/** @typedef {import('#x/FabricObject').Caller} Caller */

/**
 * @typedef {{ readonly value: ?BaseFabricValue }} Slot
 * One static variable's slot: what it holds (`null` for `void`).
 */

/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Slot>,
 *   helpers?: ReadonlyMap<string, FabricFunction|Slot>,
 *   methods: ReadonlyMap<string, FabricFunction> }} ObjectLevel
 * One class's part of an object of it or of a class under it: the class,
 * the object's slots of the instance variables the class declares, the
 * class's helper functions (and member classes' slots), if they are read
 * from outside its code (a class's static helpers, by `class.<name>`), and
 * the class's own methods, each bound to the object.
 */

/**
 * @typedef {(obj: BaseFabricValue) => ObjectLevel} MakeLevel
 * What makes a class's part of an object (see {@link ObjectLevel}), as the
 * making of an object of the class or of a class under it does: opaque
 * here, the language runtime's. For a metaclass, the object is the class
 * the part is of.
 */

/**
 * @typedef {(args: ReadonlyArray<BaseFabricValue>,
 *   keywords: ReadonlyMap<string, BaseFabricValue>) => BaseFabricValue}
 *   UserConstruct
 * What `new` of a user-defined class does, given the arguments: makes an
 * object of the class, runs its constructor, and gives the object.
 */

/**
 * @typedef {{ varNames?: ReadonlyArray<string>,
 *   methodNames?: ReadonlyArray<string>,
 *   finalMethodNames?: ReadonlyArray<string>,
 *   makeLevel?: ?MakeLevel }} Statics
 * A class's static members, as its metaclass's (see `FabricUserClass`):
 * the names of its static variables (its metaclass's instance variables),
 * of its own static methods (its metaclass's methods) and of those declared
 * `final`, and what makes its part of a class, of itself or of a class under
 * it (its metaclass's part of its one object), given that class.
 */

/**
 * The mark which makes a `FabricUserClass` a metaclass (see
 * `FabricUserClass`), given in place of a metaclass's `iota`: it names the
 * class whose metaclass it is.
 */
class MetaclassOf {
  /** @type {string} The name of the class whose metaclass it is. */
  name;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name of the class whose metaclass it is.
   */
  constructor(name) {
    this.name = name;
    Object.freeze(this);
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
 * how to make an object (`op new`).
 *
 * Its metaclass is one too, made with it: a `FabricUserClass` whose instance
 * variables are the class's static variables, whose methods are its static
 * methods, whose constructor is its static constructor, and whose superclass
 * is the metaclass of the class's superclass. The class is that metaclass's
 * one object, made as any object is (see `FabricUserObject`): a part of each
 * class from the topmost one defined by a class statement down to its own,
 * each holding that class's static variables (so each class has its own
 * copies of those of the classes over it), static helper functions, and
 * static methods, bound to this class; ready once its static initialization
 * (each part's static constructor, from the topmost class down) completes.
 * Until then, a call of its static methods, or a read of its private static
 * state from outside the code which owns it, throws the error which ends the
 * run (see the manual's page on initialization). In JS, a class cannot also be
 * a `FabricUserObject`, so it holds that object's state, a `FabricUserObject`
 * which it alone sees, and finds its static methods and state there; no program
 * ever sees that object, only the class. The methods every class has (`op new`,
 * `op instanceof from`, `accepts`, `assertAccepts`, `get name`,
 * `get superclass`, and the methods every value has) are the JS class's own
 * members, found before the static methods, so a class may not override them.
 *
 * Under a superclass, a class's table of its objects' methods is flat (see
 * {@link #methodTable}): the superclass's, which the class's own replace
 * where they have the same name; and so, being its metaclass's, is the
 * table of its static methods.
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
   * @type {ReadonlyMap<string, string>} The names of the methods declared
   * `final` by this class or one over it: each, and the name of the class
   * which declares it so (for a metaclass, the name of its one instance).
   */
  #finalMethodNames;

  /**
   * @type {?FabricUserObject} The state of the class as its metaclass's one
   * object (see the class's doc), or `null` for a metaclass, which has none.
   */
  #self;

  /**
   * @type {import('#x/FabricUserObject').MethodTable} The method table of
   * the class's objects until each is ready (see `FabricUserObject`).
   */
  #notReadyTable;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The class's `iota`, from the vat which made it.
   * @param {string} className The class's name.
   * @param {ReadonlyArray<string>} varNames The instance variables' names, in
   *   order.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {UserConstruct} construct What `new` does.
   * @param {FabricIota|MetaclassOf} metaclassIota The `iota` of the class's
   *   metaclass, from the same vat; or, for a metaclass, which this class
   *   then is, its mark.
   * @param {FabricClass} [superclass] The superclass: `Object` (the default),
   *   or a class defined by a class statement; for a metaclass, the
   *   metaclass of its instance's superclass.
   * @param {ReadonlyArray<string>} [methodNames] The names of the class's own
   *   methods (its objects'); none by default.
   * @param {?MakeLevel} [makeLevel] What makes this class's part of an
   *   object of it or of a class under it; `null` (the default) if none is
   *   ever made of a class under it.
   * @param {?{ finalMethodNames?: ReadonlyArray<string> }} [finals] The
   *   names of the class's own methods declared `final`, or `null` (the
   *   default) for none. A method a class over it declares `final` is one
   *   the class may not define.
   * @param {?Statics} [statics] The class's static members, which are its
   *   metaclass's, or `null` (the default) for none.
   */
  constructor(iota, className, varNames, isFinal, construct, metaclassIota,
      superclass = FabricClass.OBJECT, methodNames = [], makeLevel = null,
      finals = null, statics = null) {
    const metaOf =
      (metaclassIota instanceof MetaclassOf) ? metaclassIota : null;
    const superOk = (metaOf === null)
      ? ((superclass === FabricClass.OBJECT)
        || (superclass instanceof FabricUserClass))
      : ((superclass instanceof FabricClass) && superclass.isMetaclass);

    if (!(iota instanceof FabricIota)) {
      throw FlanArgError.mustBe('iota', 'FabricIota');
    } else if ((metaOf === null) && !(metaclassIota instanceof FabricIota)) {
      throw FlanArgError.mustBe('metaclassIota', 'FabricIota');
    } else if (!Array.isArray(varNames)
        || !varNames.every((n) => (typeof n === 'string'))) {
      throw FlanArgError.mustBe('varNames', 'Array<string>');
    } else if (typeof isFinal !== 'boolean') {
      throw FlanArgError.mustBe('isFinal', 'boolean');
    } else if (typeof construct !== 'function') {
      throw FlanArgError.mustBe('construct', 'function');
    } else if (!superOk) {
      throw FlanArgError.mustBe('superclass', (metaOf === null)
        ? '`Object` or a class defined by a class statement'
        : 'a metaclass');
    } else if (!Array.isArray(methodNames)) {
      throw FlanArgError.mustBe('methodNames', 'Array<string>');
    } else if ((makeLevel !== null) && (typeof makeLevel !== 'function')) {
      throw FlanArgError.mustBe('makeLevel', 'function|null');
    }

    const over = (superclass instanceof FabricUserClass) ? superclass : null;
    // The name methods declared `final` are recorded with, and errors name:
    // for a metaclass, its one instance's (whose static methods they are).
    const label      = metaOf?.name ?? className;
    const overFinals = (over === null) ? null : over.#finalMethodNames;

    for (const name of methodNames) {
      const finalIn = overFinals?.get(name);

      if (finalIn !== undefined) {
        throw FlanRuntimeError.methodNotOverridable(label, name, finalIn,
          (metaOf !== null));
      }
    }

    // A class (not a metaclass) makes its metaclass first, of which it
    // becomes the one instance.
    const metaName = FabricClass.metaclassNameOf(className);
    const meta     = (metaOf !== null)
      ? null
      : new FabricUserClass(/** @type {FabricIota} */ (metaclassIota),
        metaName, statics?.varNames ?? [], false,
        () => {
          throw FlanRuntimeError.notConstructable(metaName);
        },
        new MetaclassOf(className), superclass.metaclass,
        statics?.methodNames ?? [], statics?.makeLevel ?? null,
        { finalMethodNames: statics?.finalMethodNames ?? [] });

    super(iota, className, superclass, meta);

    // A class which adds no methods (or finals) shares its superclass's
    // table.
    /** @type {ReadonlyMap<string, FabricUserClass>} */
    let table =
      (over === null) ? FabricUserClass.#NO_METHODS : over.#methodTable;

    if (methodNames.length !== 0) {
      const own = new Map(table);

      for (const name of methodNames) {
        own.set(name, this);
      }

      table = own;
    }

    const ownFinals = finals?.finalMethodNames ?? [];
    /** @type {ReadonlyMap<string, string>} */
    let finalMethodNames = overFinals ?? FabricUserClass.#NO_FINALS;

    if (ownFinals.length !== 0) {
      const all = new Map(finalMethodNames);

      for (const name of ownFinals) {
        all.set(name, label);
      }

      finalMethodNames = all;
    }

    this.#finalMethodNames = finalMethodNames;
    this.#varNames     =
      Object.isFrozen(varNames) ? varNames : Object.freeze([...varNames]);
    this.#final        = isFinal;
    this.#construct    = construct;
    this.#levels       =
      Object.freeze([...((over === null) ? [] : over.#levels), this]);
    this.#methodTable  = table;
    this.#makeLevel    = makeLevel;
    this.#notReadyTable =
      FabricUserObject.makeNotReadyTable(label, (metaOf !== null));
    this.#self         =
      (meta === null) ? null : new FabricUserObject(iota, meta);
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
   * @returns {FabricUserObject} The state of the class as its metaclass's one
   * object (see the class's doc), for the language runtime, which makes its
   * parts. Never given to a program.
   */
  get metaclassObject() {
    if (this.#self === null) {
      throw FlanInternalError.unexpectedState('a metaclass has no metaclass');
    }

    return this.#self;
  }

  /**
   * @returns {import('#x/FabricUserObject').MethodTable} The method table of
   * the class's objects until each is ready (see `FabricUserObject`).
   */
  get notReadyTable() {
    return this.#notReadyTable;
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
   * from the topmost class's part down, a name a class under one declares
   * again written with its class's name before it; or `undefined` if it has
   * no static variables. For tools (the host's `debug` rendering, which shows
   * the state of a value which has this), not for programs.
   */
  get stateEntries() {
    const entries = this.#self?.stateEntries ?? [];

    return (entries.length === 0) ? undefined : entries;
  }

  /**
   * @override
   * @returns {boolean} Whether the class is ready: whether its static
   * initialization is complete (see the class's doc). A metaclass always is.
   */
  get objectReady() {
    return this.#self?.objectReady ?? true;
  }

  /**
   * Gets what calls the class, as a call of it does: its static method
   * `op ()`, if it has one. Raises the error which ends the run if the class
   * is not ready.
   *
   * @override
   * @returns {?Caller} What calls it, or `null` if it has no static method
   *   `op ()`.
   */
  callerElseNull() {
    const method = this.methodElseNull('op ()');

    return (method === null) ? null : (args) => method.call(args);
  }

  /**
   * Marks the class ready, once its static initialization is complete (as
   * the last of its parts' static constructors returns, or as it is made, if
   * none has one): as its metaclass's object is marked.
   */
  markReady() {
    if (this.objectReady) {
      throw FlanInternalError.unexpectedState('class already ready');
    }

    /** @type {FabricUserObject} */ (this.#self).markReady();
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
    return this.metaclassObject.guardedStateElseNull(level.metaclass, name);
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
    return this.metaclassObject.partStateElseNull(level.metaclass, name);
  }

  /**
   * Gets the static method `super.<name>` calls in the static code of this
   * class, or of a class over it, run for this class: that of this class's
   * part of the class which defines it, as for any object (see
   * `FabricUserObject`), so bound to this class. Raises the error which ends
   * the run if this class is not ready.
   *
   * @param {FabricClass} superclass The superclass of the class whose code
   *   makes the call.
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, or `null` if there is none.
   */
  superMethodElseNull(superclass, name) {
    if (this.#self === null) {
      return null;
    }

    return this.#self.superMethodElseNull(superclass.metaclass, name);
  }

  /**
   * Makes this class's part of an object of it or of a class under it (see
   * {@link ObjectLevel}); for a metaclass, of its one object, the class it is
   * the metaclass of, or of a class under that one.
   *
   * @param {BaseFabricValue} obj The object (for a metaclass, the class).
   * @returns {ObjectLevel} The part.
   */
  makeLevel(obj) {
    if (this.#makeLevel === null) {
      throw FlanInternalError.unexpectedState('class makes no levels');
    }

    return this.#makeLevel(obj);
  }

  /**
   * Gets one of the class's static methods, by name. Raises the error which
   * ends the run if the class is not ready. A metaclass has none.
   *
   * @param {string} name The method's name.
   * @returns {?FabricFunction} The method, bound to this class, or `null` if
   *   the class has none of the name.
   */
  methodElseNull(name) {
    return (this.#self === null) ? null : this.#self.methodElseNull(name);
  }

  /**
   * The model method `op new`, which `new` desugars to: makes an object of
   * the class and runs its constructor with the arguments.
   *
   * @override
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none.
   * @returns {BaseFabricValue} The new object.
   */
  ['_model_op new'](args, keywords = null) {
    return this.#construct(args, keywords ?? FabricUserClass.#NO_KEYWORDS);
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /** @type {ReadonlyMap<string, FabricUserClass>} No methods. */
  static #NO_METHODS = new Map();

  /** @type {ReadonlyMap<string, string>} No `final` methods. */
  static #NO_FINALS = new Map();

  static {
    this._prot_variadic('op new');
    this._prot_keywordArgs('op new', null);
    Object.freeze(this);
  }
}
