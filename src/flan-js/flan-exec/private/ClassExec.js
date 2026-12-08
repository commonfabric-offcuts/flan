import { FabricUserClass, FabricUserObject } from '@this/data-model';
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
 * The executable form of a class statement (a `Class` node): what defining
 * the class does, which is to make a `FabricUserClass` whose `op new` makes
 * an object and runs the constructor. It stands among a block's `funcs`
 * (see `FuncsExec`), so that the classes and functions of one run see each
 * other.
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
   */
  constructor(name, vars, construct, methods, helpers, isFinal, span) {
    this.#name      = name;
    this.#vars      = Object.freeze([...vars]);
    this.#construct = construct;
    this.#methods   = Object.freeze([...methods]);
    this.#helpers   = (helpers.length === 0)
      ? null
      : new FuncsExec(helpers, span);
    this.#final     = isFinal;
    this.#span      = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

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
        /** @type {Environment} */ (scope.env), iotaFactory, args, keywords);

    cls = new FabricUserClass(iotaFactory.makeIota(this.#name), this.#name,
      this.#vars.map((v) => v.name), this.#final, construct);

    return cls;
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

  /** @type {string} The method `new` calls. */
  static #NEW_METHOD = 'op new';

  static {
    Object.freeze(this);
  }
}
