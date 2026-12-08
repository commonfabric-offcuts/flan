import { FabricClass, FabricUserClass, FabricUserObject }
  from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { Evaluation } from '#p/Evaluation';
import { FuncsExec } from '#p/FuncsExec';
import { Variable } from '#x/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */

/** @typedef {import('#x/Environment').Environment} Environment */

/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {{ name: string, opt: boolean, init: ?ExpressionExec }} VarExec
 * An instance variable, translated: its name, whether it may hold `void`,
 * and its initializer, or `null` for none.
 */

/**
 * @typedef {{ vars: ReadonlyArray<VarExec>,
 *   methods: ReadonlyArray<FunctionExec>,
 *   helpers: ReadonlyArray<FunctionExec>,
 *   sideRefs: ReadonlyArray<string> }} StaticsExec
 * A class's static members, translated: its class variables (each with an
 * initializer), its static methods, and its static helper functions; and
 * the names of those of its class variables, static helper functions, and
 * static methods which its objects' code refers to, with class-side
 * references (`class.<name>`).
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
 * scope with `this` bound to the class, each class variable bound to a
 * variable (its slot), and the static helper functions; the static methods,
 * each made in that environment, so bound to the class; and then, once every
 * class of the run has that much, the class variables' initializers, in
 * order. A class variable read before its initializer has run (by code an
 * initializer calls) is an error, which {@link #pendingErrorElseNull} finds,
 * only once a reference has found `void`. The class-side references of its
 * objects' code (`class.<name>`) are bound then too, in the scope its
 * objects' code runs in, each to the class variable's slot, the static
 * helper function, or the static method (a function bound to the class, as
 * the class's own call of it would find).
 *
 * Making an object: a fresh `FabricUserObject`, with an `iota` from the
 * class's vat; an environment for its code, the class's scope with `this`
 * bound to the object, each instance variable bound to a variable (its
 * slot, holding `void` until assigned), and the helper functions; the
 * methods, each made in that environment, so bound to the object; then the
 * initializers, in order, and the constructor. What the parser checks of a
 * class (see `ClassChecks`) holds here: that each instance variable is
 * assigned exactly once, that nothing else assigns one, and that `this` is
 * not used before all are assigned.
 */
export class ClassExec {
  /** @type {string} The class's name. */
  #name;

  /** @type {ReadonlyArray<VarExec>} The instance variables. */
  #vars;

  /** @type {?FunctionExec} The constructor, or `null` for none. */
  #construct;

  /** @type {ReadonlyArray<FunctionExec>} The methods. */
  #methods;

  /** @type {?FuncsExec} The helper functions, or `null` for none. */
  #helpers;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {ReadonlyArray<VarExec>} The class variables. */
  #classVars;

  /** @type {ReadonlyArray<FunctionExec>} The static methods. */
  #staticMethods;

  /** @type {?FuncsExec} The static helper functions, or `null` for none. */
  #staticHelpers;

  /**
   * @type {ReadonlyArray<string>} The class variables, static helper
   * functions, and static methods its objects' code refers to with
   * class-side references.
   */
  #sideRefs;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {string} name The class's name.
   * @param {ReadonlyArray<VarExec>} vars The instance variables.
   * @param {?FunctionExec} construct The constructor, translated so that its
   *   parameters named like instance variables assign them, or `null` for
   *   none.
   * @param {ReadonlyArray<FunctionExec>} methods The methods.
   * @param {ReadonlyArray<FunctionExec>} helpers The helper functions.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @param {?StaticsExec} [statics] The static members, or `null` (the
   *   default) for none.
   */
  constructor(name, vars, construct, methods, helpers, isFinal, span,
      statics = null) {
    this.#name      = name;
    this.#vars      = Object.freeze([...vars]);
    this.#construct = construct;
    this.#methods   = Object.freeze([...methods]);
    this.#helpers   = (helpers.length === 0)
      ? null
      : new FuncsExec(helpers, span);
    this.#final     = isFinal;
    this.#span      = span;

    this.#classVars     = Object.freeze([...(statics?.vars ?? [])]);
    this.#staticMethods = Object.freeze([...(statics?.methods ?? [])]);
    this.#staticHelpers = ((statics === null) || (statics.helpers.length === 0))
      ? null
      : new FuncsExec(statics.helpers, span);
    this.#sideRefs      = Object.freeze([...(statics?.sideRefs ?? [])]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the class has a static side to set up once it
   * is made (see {@link #setUpClassSide}): class variables, static methods,
   * or static helper functions.
   */
  get hasClassSide() {
    return (this.#classVars.length !== 0)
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

    const self     = this;
    /** @type {?FabricUserClass} */
    let   cls      = null;
    // The scope its objects' code runs in: the run's, or, with class-side
    // references to bind, that with them, once the static side is set up.
    const objScope = (this.#sideRefs.length === 0) ? scope : { env: null };

    const construct = (
        /** @type {Array<BaseFabricValue>} */ args,
        /** @type {ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
      self.#makeObject(/** @type {FabricUserClass} */ (cls),
        /** @type {Environment} */ (objScope.env), iotaFactory, args,
        keywords);

    // The class's `iota`, then its metaclass's, each taking the next
    // sequence number.
    const iota = iotaFactory.makeIota(this.#name);

    cls = new FabricUserClass(iota, this.#name,
      this.#vars.map((v) => v.name), this.#final, construct,
      iotaFactory.makeIota(FabricClass.metaclassNameOf(this.#name)));

    if (objScope !== scope) {
      ClassExec.#objectScopes.set(cls, objScope);
    }

    return cls;
  }

  /**
   * Sets up the class's static side, once the names of its run are all bound
   * (see the class's doc): its class variables' slots, its static helper
   * functions, and its static methods. Gives what remains to do, to be done
   * once every class of the run is this far: the class variables'
   * initializers.
   *
   * @param {BaseFabricValue} value The class, as {@link #makeFunction} made
   *   it.
   * @param {Environment} env The environment the run's names are bound in.
   * @returns {?() => void} What initializes the class variables, or `null`
   *   if there are none.
   */
  setUpClassSide(value, env) {
    const cls   = /** @type {FabricUserClass} */ (value);
    /** @type {Map<string, Variable>} */
    const slots = new Map();
    let   cenv  = env.with(Class.THIS_NAME, cls);

    for (const v of this.#classVars) {
      // Each slot holds `void` until its initializer has run, and is pending
      // until then.
      const slot = new Variable(null, true);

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

    cls.setUp(slots, methods);

    if (this.#sideRefs.length !== 0) {
      const objScope = /** @type {{ env: ?Environment }} */ (
        ClassExec.#objectScopes.get(cls));
      let   oenv     = env;

      for (const name of this.#sideRefs) {
        const slot     = slots.get(name);
        const sideName = Class.sideNameOf(name);

        if (slot !== undefined) {
          oenv = oenv.withVariable(sideName, slot);
        } else {
          // A static helper function, or else a static method, each a
          // function bound to the class.
          oenv = oenv.with(sideName, /** @type {BaseFabricValue} */ (
            methods.get(name) ?? cenv.lookup(name)));
        }
      }

      objScope.env = oenv;
      ClassExec.#objectScopes.delete(cls);
    }

    if (this.#classVars.length === 0) {
      return null;
    }

    ClassExec.#pendingCount += this.#classVars.length;

    const classEnv = cenv;

    return () => {
      for (const v of this.#classVars) {
        const slot = /** @type {Variable} */ (slots.get(v.name));
        const init = /** @type {ExpressionExec} */ (v.init);

        slot.value = v.opt
          ? init.evaluateElseNull(classEnv)
          : Evaluation.valueOf(init, classEnv, ClassExec.#CLASS_INIT_USE);
        ClassExec.#pending.delete(slot);
        ClassExec.#pendingCount--;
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

    for (const v of this.#vars) {
      if (v.init !== null) {
        /** @type {Variable} */ (slots.get(v.name)).value = v.opt
          ? v.init.evaluateElseNull(env)
          : Evaluation.valueOf(v.init, env, ClassExec.#INIT_USE);
      }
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

  /** @type {string} The use of an initializer's value, for its error. */
  static #INIT_USE = 'the value of an instance variable';

  /**
   * @type {string} The use of a class variable's initializer's value, for
   * its error.
   */
  static #CLASS_INIT_USE = 'the value of a class variable';

  /**
   * @type {WeakMap<Variable, { className: string, name: string }>} The
   * slots of the class variables whose initializers have not yet run, each
   * with its class's name and its own.
   */
  static #pending = new WeakMap();

  /**
   * @type {number} How many class variables' initializers have not yet run,
   * of the classes set up so far (so that a reference which finds `void`
   * need look no further while it is zero, as it is but while classes are
   * being defined, or after an initializer has failed, whose variable and
   * those after it stay pending).
   */
  static #pendingCount = 0;

  /** @type {string} The method `new` calls. */
  static #NEW_METHOD = 'op new';

  /**
   * @type {WeakMap<FabricUserClass, { env: ?Environment }>} For each class
   * made whose static side is not yet set up and whose objects' code makes
   * class-side references, the scope its objects' code runs in, whose
   * environment setting it up binds.
   */
  static #objectScopes = new WeakMap();

  /**
   * Gets the error for a reference which found `void` in a variable, if
   * that is a class variable whose initializer has not yet run. Called only
   * once a reference has found `void`.
   *
   * @param {Environment} env The environment the reference is in.
   * @param {string} name The name referred to.
   * @returns {?FlanRuntimeError} The error, or `null` if the variable is no
   *   such class variable.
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
      : FlanRuntimeError.classVariableNotInitialized(pending.className,
        pending.name);
  }

  static {
    Object.freeze(this);
  }
}
