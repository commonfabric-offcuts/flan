import { FabricClass, FabricUserClass, FabricUserObject }
  from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { FuncsExec } from '#p/FuncsExec';
import { Variable } from '#x/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */

/** @typedef {import('#x/Environment').Environment} Environment */

/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {{ name: string, opt: boolean }} VarExec
 * An instance or static variable, translated: its name, and whether it may
 * hold `void`.
 */

/** @typedef {import('#p/VarSetExec').VarSetExec} VarSetExec */

/**
 * @typedef {{ vars: ReadonlyArray<VarExec>, construct: ?FunctionExec,
 *   methods: ReadonlyArray<FunctionExec>,
 *   helpers: ReadonlyArray<FunctionExec> }} StaticsExec
 * A class's static members, translated: its static variables, its static
 * constructor (which assigns them) or `null` for none, its static methods,
 * and its static helper functions.
 */

/**
 * The executable form of a class statement (a `Class` node): what defining
 * the class does, which is to make a `FabricUserClass` (and its metaclass)
 * whose `op new` makes an object and runs the constructor. It stands among a
 * block's `funcs` (see `FuncsExec`), so that the classes and functions of
 * one run see each other.
 *
 * The class's static side is set up once the run's names are all bound (see
 * {@link #setUpClassSide}): an environment for its static code, the run's
 * scope with `this` bound to the class, each static variable bound to a
 * variable (its slot), and the static helper functions; the static methods,
 * each made in that environment, so bound to the class; and then, once every
 * class of the run has that much, the static constructor (the static
 * variables' initializers and the static blocks, in the order of the class's
 * text). A static variable read before it is assigned (by code the static
 * constructor calls) is an error, which {@link #pendingErrorElseNull} finds,
 * only once a reference has found `void`. The class keeps its static
 * variables' slots and its static helper functions, for its code's
 * references to its private state (see `ClassStateExec`).
 *
 * Making an object: a fresh `FabricUserObject`, with an `iota` from the
 * class's vat; an environment for its code, the class's scope with `this`
 * bound to the object (and `class` to the class, if the objects' code
 * makes class-side references, `class.<name>`), each instance variable
 * bound to a variable (its slot, holding `void` until assigned), and the
 * helper functions; the methods, each made in that environment, so bound to
 * the object; then the constructor, which holds the initializers, as
 * assignments before the rest of its body. A constructor which is the
 * initializers alone, with no parameters, is run as those assignments, with
 * no function made or called (its translation's `inits`), and `new` given
 * arguments is then an error after they run, as for a class with no
 * constructor. What the parser checks of a class (see `ClassChecks`) holds
 * here: that each instance variable is assigned exactly once, that nothing
 * else assigns one, and that `this` is not used before all are assigned.
 */
export class ClassExec {
  /** @type {string} The class's name. */
  #name;

  /** @type {ReadonlyArray<VarExec>} The instance variables. */
  #vars;

  /**
   * @type {ReadonlyArray<VarSetExec>} The initializers run with no
   * constructor function (see the class's doc), or none.
   */
  #inits;

  /** @type {?FunctionExec} The constructor, or `null` for none. */
  #construct;

  /** @type {ReadonlyArray<FunctionExec>} The methods. */
  #methods;

  /** @type {?FuncsExec} The helper functions, or `null` for none. */
  #helpers;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {ReadonlyArray<VarExec>} The static variables. */
  #staticVars;

  /** @type {ReadonlyArray<FunctionExec>} The static methods. */
  #staticMethods;

  /** @type {?FuncsExec} The static helper functions, or `null` for none. */
  #staticHelpers;

  /** @type {?FunctionExec} The static constructor, or `null` for none. */
  #staticConstruct;

  /**
   * @type {boolean} Whether its objects' code makes class-side references
   * (`class.<name>`), for which `class` is bound to the class.
   */
  #usesClass;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {string} name The class's name.
   * @param {ReadonlyArray<VarExec>} vars The instance variables.
   * @param {ReadonlyArray<VarSetExec>} inits The initializers run with no
   *   constructor function (a constructor which is the initializers alone,
   *   with no parameters), or none.
   * @param {?FunctionExec} construct The constructor, translated so that its
   *   parameters named like instance variables assign them, or `null` for
   *   none.
   * @param {ReadonlyArray<FunctionExec>} methods The methods.
   * @param {ReadonlyArray<FunctionExec>} helpers The helper functions.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @param {?StaticsExec} [statics] The static members, or `null` (the
   *   default) for none.
   * @param {boolean} [usesClass] Whether its objects' code makes class-side
   *   references (`class.<name>`); `false` by default.
   */
  constructor(name, vars, inits, construct, methods, helpers, isFinal, span,
      statics = null, usesClass = false) {
    this.#name      = name;
    this.#vars      = Object.freeze([...vars]);
    this.#inits     = Object.freeze([...inits]);
    this.#construct = construct;
    this.#methods   = Object.freeze([...methods]);
    this.#helpers   = (helpers.length === 0)
      ? null
      : new FuncsExec(helpers, span);
    this.#final     = isFinal;
    this.#span      = span;

    this.#staticVars    = Object.freeze([...(statics?.vars ?? [])]);
    this.#staticMethods = Object.freeze([...(statics?.methods ?? [])]);
    this.#staticHelpers = ((statics === null) || (statics.helpers.length === 0))
      ? null
      : new FuncsExec(statics.helpers, span);
    this.#staticConstruct = statics?.construct ?? null;
    this.#usesClass     = usesClass;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the class has a static side to set up once it
   * is made (see {@link #setUpClassSide}): static variables, a static
   * constructor, static methods, or static helper functions.
   */
  get hasClassSide() {
    return (this.#staticVars.length !== 0)
      || (this.#staticConstruct !== null)
      || (this.#staticMethods.length !== 0)
      || (this.#staticHelpers !== null);
  }

  /** @returns {string} The class's name. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Makes the class, as `FuncsExec` makes each of a block's definitions:
   * its code runs in the scope the definitions are bound in, which is
   * `scope.env` once they all are.
   *
   * @param {Environment} env The environment the class is defined in.
   * @param {{ env: ?Environment }} scope The scope its code runs in.
   * @returns {FabricUserClass} The class.
   */
  makeFunction(env, scope) {
    const iotaFactory = env.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('env', 'an environment of a vat');
    }

    const self = this;
    /** @type {?FabricUserClass} */
    let   cls  = null;

    const construct = (
        /** @type {Array<BaseFabricValue>} */ args,
        /** @type {ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
      self.#makeObject(/** @type {FabricUserClass} */ (cls),
        /** @type {Environment} */ (scope.env), iotaFactory, args,
        keywords);

    // The class's `iota`, then its metaclass's, each taking the next
    // sequence number.
    const iota = iotaFactory.makeIota(this.#name);

    cls = new FabricUserClass(iota, this.#name,
      this.#vars.map((v) => v.name), this.#final, construct,
      iotaFactory.makeIota(FabricClass.metaclassNameOf(this.#name)));

    return cls;
  }

  /**
   * Sets up the class's static side, once the names of its run are all bound
   * (see the class's doc): its static variables' slots, its static helper
   * functions, and its static methods. Gives what remains to do, to be done
   * once every class of the run is this far: the static constructor.
   *
   * @param {BaseFabricValue} value The class, as {@link #makeFunction} made
   *   it.
   * @param {Environment} env The environment the run's names are bound in.
   * @returns {?() => void} What runs the static constructor, or `null` if
   *   there is none.
   */
  setUpClassSide(value, env) {
    const cls   = /** @type {FabricUserClass} */ (value);
    /** @type {Map<string, Variable>} */
    const slots = new Map();
    let   cenv  = env.with(Class.THIS_NAME, cls);

    for (const v of this.#staticVars) {
      // Each slot holds `void` until it is assigned, and is pending until
      // then.
      const slot = new ClassExec.#StaticSlot();

      slots.set(v.name, slot);
      ClassExec.#pending.set(slot, { className: this.#name, name: v.name });
      cenv = cenv.withVariable(v.name, slot);
    }

    if (this.#staticHelpers !== null) {
      cenv = this.#staticHelpers.bind(cenv);
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();
    const scope   = { env: cenv };

    for (const m of this.#staticMethods) {
      methods.set(/** @type {string} */ (m.name),
        m.makeFunction(cenv, scope));
    }

    /** @type {Map<string, FabricFunction>} */
    const helpers = new Map();

    for (const name of this.#staticHelpers?.names ?? []) {
      helpers.set(name,
        /** @type {FabricFunction} */ (cenv.lookup(name)));
    }

    cls.setUp(slots, methods, helpers);

    const construct = this.#staticConstruct;

    if (construct === null) {
      // The parser's checks guarantee there are no static variables, which
      // only the static constructor assigns.
      return null;
    }

    ClassExec.#pendingCount += this.#staticVars.length;

    return () => {
      construct.makeFunction(cenv, scope).call([], null);

      for (const v of this.#staticVars) {
        if (ClassExec.#pending.has(
          /** @type {Variable} */ (slots.get(v.name)))) {
          // The parser's checks guarantee every slot is assigned.
          throw FlanInternalError.unexpectedState(
            `static variable \`${v.name}\` not assigned`);
        }
      }
    };
  }

  /**
   * Makes an object of the class: see the class's doc.
   *
   * @param {FabricUserClass} cls The class.
   * @param {Environment} base The scope the class's code runs in.
   * @param {import('@this/data-model').IotaFactory} iotaFactory The vat's
   *   identities.
   * @param {Array<BaseFabricValue>} args The positional arguments of `new`.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments of `new`.
   * @returns {FabricUserObject} The object.
   */
  #makeObject(cls, base, iotaFactory, args, keywords) {
    // The object's `iota` is named after its class, which is what `debug`
    // writes of it: `#object(<class>)`.
    const obj   = new FabricUserObject(iotaFactory.makeIota(this.#name), cls);
    /** @type {Map<string, Variable>} */
    const slots = new Map();
    let   env   = base.with(Class.THIS_NAME, obj);

    if (this.#usesClass) {
      env = env.with(Class.KEYWORD, cls);
    }

    for (const v of this.#vars) {
      // Each slot may hold `void` until assigned; the parser's checks keep
      // a slot that may not from being read or left so.
      const slot = new Variable(null, true);

      slots.set(v.name, slot);
      env = env.withVariable(v.name, slot);
    }

    if (this.#helpers !== null) {
      env = this.#helpers.bind(env);
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();
    const scope   = { env };

    for (const m of this.#methods) {
      methods.set(/** @type {string} */ (m.name), m.makeFunction(env, scope));
    }

    obj.setUp(slots, methods);

    for (const init of this.#inits) {
      init.execute(env);
    }

    if (this.#construct === null) {
      if ((args.length !== 0) || (keywords.size !== 0)) {
        throw FlanRuntimeError.methodArgCount(ClassExec.#NEW_METHOD, 0,
          args.length);
      }
    } else {
      this.#construct.makeFunction(env, scope)
        .call(args, (keywords.size === 0) ? null : keywords);
    }

    for (const v of this.#vars) {
      const slot = /** @type {Variable} */ (slots.get(v.name));

      if (!v.opt && (slot.value === null)) {
        // The parser's checks guarantee every slot is assigned.
        throw FlanInternalError.unexpectedState(
          `instance variable \`${v.name}\` not assigned`);
      }
    }

    return obj;
  }

  //
  // Static members
  //

  /**
   * @type {WeakMap<Variable, { className: string, name: string }>} The
   * slots of the static variables not yet assigned, each with its class's
   * name and its own.
   */
  static #pending = new WeakMap();

  /**
   * @type {number} How many static variables are not yet assigned, of the
   * classes set up so far (so that a reference which finds `void` need look
   * no further while it is zero, as it is but while classes are being
   * defined, or after a static constructor has failed, whose unassigned
   * variables stay pending).
   */
  static #pendingCount = 0;

  /** @type {string} The method `new` calls. */
  static #NEW_METHOD = 'op new';

  /**
   * Gets the error for a reference which found `void` in a variable, if
   * that is a static variable whose initializer has not yet run. Called only
   * once a reference has found `void`.
   *
   * @param {Environment} env The environment the reference is in.
   * @param {string} name The name referred to.
   * @returns {?FlanRuntimeError} The error, or `null` if the variable is no
   *   such static variable.
   */
  static pendingErrorElseNull(env, name) {
    if (ClassExec.#pendingCount === 0) {
      return null;
    }

    const variable = env.variableElseNull(name);
    const pending  = (variable === null)
      ? undefined
      : ClassExec.#pending.get(variable);

    return (pending === undefined)
      ? null
      : FlanRuntimeError.staticVariableNotInitialized(pending.className,
        pending.name);
  }

  /**
   * Gets the error for a reference which found `void` in a static variable's
   * slot, if its initializer has not yet run. Called only once a reference
   * has found `void`.
   *
   * @param {object} slot The slot.
   * @returns {?FlanRuntimeError} The error, or `null` if the initializer has
   *   run.
   */
  static pendingErrorOfSlotElseNull(slot) {
    if (ClassExec.#pendingCount === 0) {
      return null;
    }

    const pending = ClassExec.#pending.get(/** @type {Variable} */ (slot));

    return (pending === undefined)
      ? null
      : FlanRuntimeError.staticVariableNotInitialized(pending.className,
        pending.name);
  }

  /**
   * A static variable's slot: a variable which holds `void` until it is
   * assigned, and is pending until then (see {@link #pending}), whatever
   * the value assigned, `void` included.
   */
  static #StaticSlot = class StaticSlot extends Variable {
    /** Constructs an instance, holding `void`. */
    constructor() {
      super(null, true);
    }

    /** @returns {?BaseFabricValue} The value, or `null` for `void`. */
    get value() {
      return super.value;
    }

    /**
     * Sets the value, which settles the slot if it was pending.
     *
     * @param {?BaseFabricValue} value The value, or `null` for `void`.
     */
    set value(value) {
      super.value = value;

      if (ClassExec.#pending.delete(this)) {
        ClassExec.#pendingCount--;
      }
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
