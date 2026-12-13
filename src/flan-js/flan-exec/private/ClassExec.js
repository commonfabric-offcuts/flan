import {
  FabricClass, FabricObject, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { FuncsExec } from '#p/FuncsExec';
import { PendingVariables } from '#p/PendingVariables';
import { Variable } from '#p/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */

/** @typedef {import('#p/Environment').Environment} Environment */

/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */

/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Variable>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: (args: Array<BaseFabricValue>,
 *     keywords: ReadonlyMap<string, BaseFabricValue>) => void,
 *   check: () => void }} Level
 * A class's part of an object being made (see `FabricUserClass`), with what
 * runs the class's construction on it (its initializers and constructor,
 * given the arguments, which also make its member classes) and what checks,
 * once the object is made, that its instance variables are assigned.
 */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Variable>,
 *   helpers: ReadonlyMap<string, FabricFunction|Variable>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: ?(() => void) }} StaticLevel
 * A class's part of a class (of itself, or of a class under it), which is
 * its metaclass's part of its metaclass's one object (see
 * `FabricUserClass`): the metaclass (`cls`); its static variables' slots, its
 * static helper functions (and its static member classes' slots) and static
 * methods, bound to the class the part is of; and what runs its static
 * constructor on the part, or `null` if it has none.
 */

/**
 * @typedef {{ name: string, opt: boolean, memberClass?: boolean }} VarExec
 * An instance or static variable, translated: its name, whether it may hold
 * `void`, and whether it is a member class's slot (which the constructor
 * assigns the class it makes; it is no part of the object's state).
 */

/** @typedef {import('#p/VarSetExec').VarSetExec} VarSetExec */

/**
 * @typedef {{ inits: ReadonlyArray<VarSetExec>,
 *   post: ReadonlyArray<VarSetExec>, pass: boolean,
 *   superSpan: ?FlanSpan }} SimpleConstructor
 * A constructor run with no function made or called (see `ClassExec`): the
 * assignments of instance variables it makes before its call of the
 * superclass's construction (`inits`) and after it (`post`); whether that
 * call passes all of `new`'s arguments (`pass`), or is `super()`, with none
 * (so that `new` takes none); and the call's span (`superSpan`), or `null`
 * for none (a call the parser wrote in).
 */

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
 * {@link #setUpClassSide}): the class's parts, one of each class from the
 * topmost one defined by a class statement down to it, as an object has
 * (see `FabricUserClass`), each made by its class's code for this class
 * (see {@link #makeStaticLevel}): an environment for that class's static
 * code, the run's scope with `this` bound to this class, each of that
 * class's static variables (and static member classes) bound to a variable
 * of this class's (its slot), and its static helper functions; its static
 * methods, each made in that environment; and its static constructor (its
 * static variables' initializers, its static member classes' making, and
 * its static blocks, in the order of its text). Once every class of the run
 * has that much, each part's static constructor runs, from the topmost
 * class's down, and then the class is ready (see `FabricUserClass`, and the
 * manual's page on initialization): until then, its static methods, and its
 * private static state read from outside the static code which owns it,
 * are refused, and the static code's own reads of its static variables are
 * those definite assignment allows (see `ClassChecks`).
 *
 * A class evaluates its superclass expression (which the parser makes a
 * reference to `Object` for a class with no `extends`) as the class is
 * made, in the scope of its run, where the run's definitions after it are
 * not yet evaluated (see `FuncsExec`); the value is the superclass, which
 * is `Object` or a class of a class statement, not `final`. Its code's
 * environments bind `super` to the superclass (where the code uses it). The
 * class's tables are flat (see `FabricUserClass`): its static methods are
 * the superclass's, made for the class, and its own.
 *
 * Making an object: a fresh `FabricUserObject`, with an `iota` from the
 * class's vat; for each class from the topmost one defined by a class
 * statement down to the class (see `FabricUserClass`), its part of the
 * object, each made by its own class's code as follows; and its methods,
 * flattened from the parts by the class's table. Then the class's
 * construction runs, whose `super(<args>)` runs the superclass's on the same
 * object (see {@link ClassExec.superConstruct}). A part: an environment for
 * its class's code, the class's scope with `this`
 * bound to the object (and `class` to the class, if the objects' code
 * makes class-side references, `class.<name>`), each instance variable
 * bound to a variable (its slot, holding `void` until assigned), and the
 * helper functions; the methods, each made in that environment, so bound to
 * the object; then the constructor, which holds the initializers, as
 * assignments before the rest of its body, and calls the superclass's
 * construction, `super(<args>)`, exactly once. A constructor which does
 * nothing but that and assign instance variables, either passing all its
 * arguments to `super(...)` (as the one the parser makes for a class whose
 * text has no `constructor` does) or taking none and calling `super()`, is
 * run as those assignments and the superclass's construction, with no
 * function made or called (its translation's `SimpleConstructor`). What the
 * parser checks of a class (see
 * `ClassChecks`) holds here: that each instance variable is assigned exactly
 * once, that nothing else assigns one, and that no constructor uses `this`
 * (so no reference to the object is made before `new` gives it).
 */
export class ClassExec {
  /**
   * @type {string} The class's name, which its own code binds: `(anonymous)`
   * for an anonymous class.
   */
  #name;

  /**
   * @type {?string} The name of the class's `iota`s (its own, its
   * metaclass's, and its objects'): its name, or `null` for an anonymous
   * class, whose `iota`s have no name, so that their written forms show
   * their sequence numbers.
   */
  #iotaName;

  /** @type {ReadonlyArray<VarExec>} The instance variables. */
  #vars;

  /**
   * @type {?SimpleConstructor} The constructor, if it is run with no
   * function made or called (see the class's doc), or `null` if not.
   */
  #simple;

  /**
   * @type {?FunctionExec} The constructor, or `null` if it is run with no
   * function made or called (see the class's doc).
   */
  #construct;

  /** @type {ReadonlyArray<FunctionExec>} The methods. */
  #methods;

  /** @type {?FuncsExec} The helper functions, or `null` for none. */
  #helpers;

  /**
   * @type {ReadonlyArray<string>} The names of the methods declared
   * `final`.
   */
  #finalMethods;

  /**
   * @type {ReadonlyArray<string>} The names of the static methods declared
   * `final`.
   */
  #finalStatics;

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

  /** @type {ExpressionExec} The superclass expression. */
  #superclass;

  /**
   * @type {boolean} Whether its code refers to `super`, for which `super`
   * is bound in it (to the superclass).
   */
  #usesSuper;

  /**
   * @type {boolean} Whether its code refers to its own name (`(anonymous)`
   * for an anonymous class), for which a class expression binds that name
   * around its code (see {@link #evaluateElseNull}).
   */
  #bindsSelf;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {{ vars: ReadonlyArray<string>, methods: ReadonlyArray<string>,
   *   finals: { finalMethods: ReadonlyArray<string> },
   *   staticVars: ReadonlyArray<string>,
   *   staticMethods: ReadonlyArray<string> }} The names the class's
   * `FabricUserClass` is made with (see {@link #makeFunction}): its instance
   * and static variables' (member classes' slots left out), its methods' and
   * static methods', and its `final` methods'.
   */
  #names;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The class's name, or `null` for an anonymous
   *   class.
   * @param {ReadonlyArray<VarExec>} vars The instance variables.
   * @param {?SimpleConstructor} simple The constructor, if it is run with
   *   no function made or called (see the class's doc), or `null` if not.
   * @param {?FunctionExec} construct The constructor, or `null` if it is
   *   run with no function made or called.
   * @param {ReadonlyArray<FunctionExec>} methods The methods.
   * @param {ReadonlyArray<FunctionExec>} helpers The helper functions.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @param {ExpressionExec} superclass The superclass expression.
   * @param {?StaticsExec} [statics] The static members, or `null` (the
   *   default) for none.
   * @param {boolean} [usesClass] Whether its objects' code makes class-side
   *   references (`class.<name>`); `false` by default.
   * @param {boolean} [usesSuper] Whether its code refers to `super`;
   *   `false` by default.
   * @param {boolean} [bindsSelf] Whether its code refers to its own name;
   *   `true` by default.
   * @param {?{ instance: ReadonlyArray<string>,
   *   static: ReadonlyArray<string> }} [finals] The names of its methods and
   *   static methods declared `final`, or `null` (the default) for none.
   */
  constructor(name, vars, simple, construct, methods, helpers, isFinal, span,
      superclass, statics = null, usesClass = false, usesSuper = false,
      bindsSelf = true, finals = null) {
    this.#name      = name ?? FabricObject.ANONYMOUS_NAME;
    this.#iotaName  = name;
    this.#vars      = Object.freeze([...vars]);
    this.#simple    = simple;
    this.#construct = construct;
    this.#methods   = Object.freeze([...methods]);
    this.#helpers   = (helpers.length === 0)
      ? null
      : new FuncsExec(helpers, span);
    this.#finalMethods  = Object.freeze([...(finals?.instance ?? [])]);
    this.#finalStatics  = Object.freeze([...(finals?.static ?? [])]);
    this.#final     = isFinal;
    this.#span      = span;

    this.#staticVars    = Object.freeze([...(statics?.vars ?? [])]);
    this.#staticMethods = Object.freeze([...(statics?.methods ?? [])]);
    this.#staticHelpers = ((statics === null) || (statics.helpers.length === 0))
      ? null
      : new FuncsExec(statics.helpers, span);
    this.#staticConstruct = statics?.construct ?? null;
    this.#usesClass     = usesClass;
    this.#superclass    = superclass;
    this.#usesSuper     = usesSuper;
    this.#bindsSelf     = bindsSelf;

    const varNames = (/** @type {ReadonlyArray<VarExec>} */ vs) =>
      Object.freeze(vs.filter((v) => !v.memberClass).map((v) => v.name));
    const funcNames = (/** @type {ReadonlyArray<FunctionExec>} */ fs) =>
      Object.freeze(fs.map((f) => /** @type {string} */ (f.name)));

    this.#names = Object.freeze({
      vars:          varNames(this.#vars),
      methods:       funcNames(this.#methods),
      finals:        Object.freeze({ finalMethods: this.#finalMethods }),
      staticVars:    varNames(this.#staticVars),
      staticMethods: funcNames(this.#staticMethods)
    });
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the class has a static side to set up once it
   * is made (see {@link #setUpClassSide}), which every class has: its
   * static methods include those it inherits, which only its superclass's
   * value says.
   */
  get hasClassSide() {
    return true;
  }

  /**
   * @returns {boolean} Whether the class has a superclass expression, which
   * is evaluated as the class is made (see {@link #makeFunction}): every
   * class has one.
   */
  get hasSuperclass() {
    return true;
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
   * Evaluates this as a class expression: makes the class where the
   * expression stands, its superclass expression evaluated in `env`, its
   * own code in `env` with its name bound to it (as a function expression's
   * name is in its body), and sets up its static side, running its static
   * constructor.
   *
   * @param {Environment} env The environment.
   * @returns {FabricUserClass} The class.
   */
  evaluateElseNull(env) {
    /** @type {{ env: ?Environment }} */
    const scope = { env };

    try {
      const cls = this.makeFunction(env, scope);

      // Its own name is bound around its code only where the code refers
      // to it, as the class's text says.
      scope.env = this.#bindsSelf ? env.with(this.#name, cls) : env;

      const init = this.setUpClassSide(cls, scope.env);

      if (init !== null) {
        init();
      }

      return cls;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Makes the class, as `FuncsExec` makes each of a block's definitions:
   * its code runs in the scope the definitions are bound in, which is
   * `scope.env` once they all are. A class with a superclass evaluates its
   * superclass expression now, in `scope.env` as it is while the class is
   * made (see `FuncsExec`).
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

    const superclass =
      this.#superclassOf(/** @type {Environment} */ (scope.env ?? env));
    const self = this;
    /** @type {?FabricUserClass} */
    let   cls  = null;
    /**
     * @type {?Environment} The scope the class's objects' code runs in,
     * once made (on the first object): its run's scope, binding `class` and
     * `super` if the code uses them.
     */
    let   base = null;
    const baseOf = () => base ??= self.#objectBaseOf(
      /** @type {FabricUserClass} */ (cls),
      /** @type {Environment} */ (scope.env));

    const construct = (
        /** @type {Array<BaseFabricValue>} */ args,
        /** @type {ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
      self.#makeObject(/** @type {FabricUserClass} */ (cls), baseOf(),
        iotaFactory, args, keywords);
    const makeLevel = (/** @type {BaseFabricValue} */ obj) =>
      self.#makeLevel(/** @type {FabricUserClass} */ (cls), baseOf(),
        /** @type {FabricUserObject} */ (obj));
    // A part of a class is made only once the run's names are all bound
    // (see {@link #setUpClassSide}), in the scope they are bound in.
    const makeStaticLevel = (/** @type {BaseFabricValue} */ receiver) =>
      self.#makeStaticLevel(/** @type {FabricUserClass} */ (cls),
        /** @type {Environment} */ (scope.env),
        /** @type {FabricUserClass} */ (receiver));

    // The class's `iota`, then its metaclass's, each taking the next
    // sequence number.
    const iota = iotaFactory.makeIota(this.#iotaName);

    try {
      const names = this.#names;

      cls = new FabricUserClass(iota, this.#name, names.vars, this.#final,
        construct,
        iotaFactory.makeIota((this.#iotaName === null)
          ? null
          : FabricClass.metaclassNameOf(this.#iotaName)),
        superclass, names.methods, makeLevel, names.finals,
        {
          varNames:     names.staticVars,
          methodNames:  names.staticMethods,
          finalMethods: this.#finalStatics,
          makeLevel:    makeStaticLevel
        });
    } catch (e) {
      // A method or static method a class over it declares `final`.
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    return cls;
  }

  /**
   * Sets up the class's static side, once the names of its run are all bound
   * (see the class's doc), as the making of an object of its metaclass,
   * which the class is (see `FabricUserClass`): its parts, one of each class
   * from the topmost one defined by a class statement down to it, this
   * class's own made here and the others by those classes, and its static
   * methods, flattened from the parts. Gives what remains to do, to be done
   * once every class of the run is this far: running the parts' static
   * constructors, from the topmost class's down (as each calls its
   * superclass's construction first, taking no arguments), after which the
   * class is ready.
   *
   * @param {BaseFabricValue} value The class, as {@link #makeFunction} made
   *   it.
   * @param {Environment} env The environment the run's names are bound in.
   * @returns {?() => void} What runs the static constructors, or `null` if
   *   there are none (the class being ready already).
   */
  setUpClassSide(value, env) {
    const cls    = /** @type {FabricUserClass} */ (value);
    const levels = ClassExec.#setUpParts(cls.metaclassObject,
      /** @type {FabricUserClass} */ (cls.metaclass), cls,
      this.#makeStaticLevel(cls, env, cls));
    const runs   = [...levels.values()]
      .map((p) => /** @type {StaticLevel} */ (/** @type {*} */ (p)).run)
      .filter((r) => r !== null);

    if (runs.length === 0) {
      // No part has a static constructor, so (the parser's checks
      // guarantee) no static variables: the class is ready now.
      cls.markReady();
      return null;
    }

    return () => {
      for (const run of runs) {
        /** @type {() => void} */ (run)();
      }

      // Its static initialization is complete: the class is ready. (If a
      // static constructor throws, the class is never ready.)
      cls.markReady();
    };
  }

  /**
   * Makes this class's part of a class: of itself, or of a class under it
   * (see `FabricUserClass`), as an object's part is made (see {@link
   * #makeLevel}): an environment for this class's static code, the run's
   * scope with `this` bound to the class the part is of (and `super` to this
   * class's superclass, if the code refers to it), each static variable bound
   * to a variable (its slot, holding `void` until the static constructor
   * assigns it), and the static helper functions; the static methods, each
   * made in that environment; and what runs the static constructor there.
   *
   * @param {FabricUserClass} cls This class.
   * @param {Environment} env The environment its run's names are bound in.
   * @param {FabricUserClass} receiver The class the part is of.
   * @returns {StaticLevel} The part.
   */
  #makeStaticLevel(cls, env, receiver) {
    /** @type {Map<string, Variable>} */
    const slots = new Map();
    let   cenv  = env.with(Class.THIS_NAME, receiver);

    if (this.#usesSuper) {
      cenv = cenv.with(Class.SUPER_NAME,
        /** @type {FabricClass} */ (cls.superclass));
    }

    /** @type {Map<string, *>} */
    const helpers = new Map();

    for (const v of this.#staticVars) {
      // A static member class's slot is bound, and found as the static
      // helpers are, but is no part of the class's state.
      const slot = new Variable(null, true);

      (v.memberClass ? helpers : slots).set(v.name, slot);
      cenv = cenv.withVariable(v.name, slot);
    }

    if (this.#staticHelpers !== null) {
      cenv = this.#staticHelpers.bind(cenv);
    }

    const scope = { env: cenv };
    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (const m of this.#staticMethods) {
      methods.set(/** @type {string} */ (m.name), m.makeFunction(cenv, scope));
    }

    for (const name of this.#staticHelpers?.names ?? []) {
      helpers.set(name, /** @type {FabricFunction} */ (cenv.lookup(name)));
    }

    const construct = this.#staticConstruct;
    const run = (construct === null)
      ? null
      : () => {
        construct.makeFunction(cenv, scope).call([], null);
      };

    return {
      cls: /** @type {FabricUserClass} */ (cls.metaclass),
      slots, helpers, methods, run
    };
  }

  /**
   * Evaluates the class's superclass expression, in the scope of its run as
   * it is while the class is made, and checks that the value is a class
   * which may be extended: `Object`, or a class of a class statement which
   * is not `final`.
   *
   * @param {Environment} env The environment to evaluate it in.
   * @returns {FabricClass} The superclass.
   */
  #superclassOf(env) {
    const exec = /** @type {ExpressionExec} */ (this.#superclass);

    try {
      const value = exec.evaluateElseNull(env);

      if (value === null) {
        throw FlanRuntimeError.voidFor('a class\'s superclass');
      } else if (!(value instanceof FabricClass)) {
        throw FlanRuntimeError.notAClass(value.typeName,
          (value instanceof FabricObject) ? value.className : null,
          Class.EXTENDS_KEYWORD);
      } else if ((value !== FabricClass.OBJECT)
          && (!(value instanceof FabricUserClass) || value.isFinal
            || value.isMetaclass)) {
        // A built-in class (but `Object`) or a metaclass is final, as is a
        // class declared so; `Value` and `Any` are sealed.
        throw FlanRuntimeError.notExtendable(value.classNameString,
          (value === FabricClass.VALUE) || (value === FabricClass.ANY));
      }

      return value;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, exec.span);
    }
  }

  /**
   * Makes the scope the class's objects' code runs in, around each object's
   * own (see {@link #makeLevel}): the class's run's scope, with `class`
   * bound to the class if its objects' code makes class-side references,
   * and `super` to its superclass if the code refers to it.
   *
   * @param {FabricUserClass} cls The class.
   * @param {Environment} runScope The scope of the class's run.
   * @returns {Environment} The scope.
   */
  #objectBaseOf(cls, runScope) {
    let env = runScope;

    if (this.#usesClass) {
      env = env.with(Class.KEYWORD, cls);
    }

    if (this.#usesSuper) {
      env = env.with(Class.SUPER_NAME,
        /** @type {FabricClass} */ (cls.superclass));
    }

    return env;
  }

  /**
   * Makes the class's part of an object (see the class's doc): its
   * environment, slots, helper functions, and methods, and what runs its
   * construction and checks it.
   *
   * @param {FabricUserClass} cls The class.
   * @param {Environment} base The scope the class's objects' code runs in
   *   (see {@link #objectBaseOf}).
   * @param {FabricUserObject} obj The object.
   * @returns {Level} The part.
   */
  #makeLevel(cls, base, obj) {
    /** @type {Map<string, Variable>} */
    const slots = new Map();
    let   env   = base.with(Class.THIS_NAME, obj);

    for (const v of this.#vars) {
      // Each slot may hold `void` until assigned; the parser's checks keep
      // a slot that may not from being read or left so. A member class's
      // slot is bound, but is no part of the object's state.
      const slot = new Variable(null, true);

      if (!v.memberClass) {
        slots.set(v.name, slot);
      }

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

    return {
      cls, slots, methods,
      run:   (args, keywords) =>
        this.#runLevel(cls, env, scope, obj, args, keywords),
      check: () => this.#checkLevel(slots)
    };
  }

  /**
   * Runs the class's construction on its part of an object: its
   * initializers and its constructor, which runs the superclass's
   * construction (see the class's doc).
   *
   * @param {FabricUserClass} cls The class.
   * @param {Environment} env The environment of the class's part.
   * @param {{ env: ?Environment }} scope The scope of the class's part.
   * @param {FabricUserObject} obj The object.
   * @param {Array<BaseFabricValue>} args The arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   */
  #runLevel(cls, env, scope, obj, args, keywords) {
    const simple = this.#simple;

    if (simple === null) {
      /** @type {FunctionExec} */ (this.#construct).makeFunction(env, scope)
        .call(args, (keywords.size === 0) ? null : keywords);
      return;
    }

    const superclass = /** @type {FabricClass} */ (cls.superclass);

    if (simple.pass) {
      for (const init of simple.inits) {
        init.execute(env);
      }

      ClassExec.superConstruct(obj, superclass, args, keywords);
      return;
    }

    // It takes no arguments, as `super()` gives none.
    if (keywords.size !== 0) {
      throw FlanRuntimeError.methodNoKeyword(ClassExec.NEW_METHOD,
        /** @type {string} */ (keywords.keys().next().value));
    } else if (args.length !== 0) {
      throw FlanRuntimeError.methodArgCount(ClassExec.NEW_METHOD, 0,
        args.length);
    }

    for (const init of simple.inits) {
      init.execute(env);
    }

    try {
      ClassExec.superConstruct(obj, superclass, [], ClassExec.#NO_KEYWORDS);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, simple.superSpan);
    }

    for (const set of simple.post) {
      set.execute(env);
    }
  }

  /**
   * Checks that a part of an object has each instance variable assigned,
   * once the object is made.
   *
   * @param {ReadonlyMap<string, Variable>} slots The part's slots.
   */
  #checkLevel(slots) {
    for (const v of this.#vars) {
      if (v.memberClass) {
        continue;
      }

      const slot = /** @type {Variable} */ (slots.get(v.name));

      if (!v.opt && (slot.value === null)) {
        // The parser's checks guarantee every slot is assigned.
        throw FlanInternalError.unexpectedState(
          `instance variable \`${v.name}\` not assigned`);
      }
    }
  }

  /**
   * Makes an object of the class: see the class's doc.
   *
   * @param {FabricUserClass} cls The class.
   * @param {Environment} base The scope the class's objects' code runs in
   *   (see {@link #objectBaseOf}).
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
    const obj     = new FabricUserObject(iotaFactory.makeIota(this.#iotaName),
      cls);
    const classes = cls.levels;

    if (classes.length === 1) {
      // No class of a class statement over this one: one part.
      const level = this.#makeLevel(cls, base, obj);

      obj.setUp(level.slots, level.methods);
      level.run(args, keywords);
      level.check();
      obj.markReady();
      return obj;
    }

    const levels = /** @type {Map<FabricUserClass, Level>} */ (
      ClassExec.#setUpParts(obj, cls, obj,
        this.#makeLevel(cls, base, obj)));
    const own    = /** @type {Level} */ (levels.get(cls));

    ClassExec.#constructing.set(obj, levels);

    try {
      own.run(args, keywords);
    } finally {
      ClassExec.#constructing.delete(obj);
    }

    for (const level of levels.values()) {
      level.check();
    }

    obj.markReady();
    return obj;
  }

  //
  // Static members
  //

  /**
   * @type {string} The method `new` calls, as `super(<args>)` does (see
   * {@link #superConstruct}).
   */
  static NEW_METHOD = 'op new';

  /**
   * @type {WeakMap<FabricUserObject, ReadonlyMap<FabricUserClass, Level>>}
   * The parts of the objects being made, by object, while their
   * construction runs, for `super(<args>)` to run a superclass's part's.
   */
  static #constructing = new WeakMap();

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Runs a superclass's construction on an object being made, as
   * `super(<args>)` in a class's constructor does: the superclass's part's
   * (see {@link #makeObject});
   * or, for `Object`, nothing, given no arguments.
   *
   * @param {FabricUserObject} obj The object.
   * @param {FabricClass} superclass The superclass.
   * @param {Array<BaseFabricValue>} args The arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @returns {null} Nothing: `void`.
   */
  static superConstruct(obj, superclass, args, keywords) {
    if (!(superclass instanceof FabricUserClass)) {
      if (keywords.size !== 0) {
        throw FlanRuntimeError.methodNoKeyword(ClassExec.NEW_METHOD,
          /** @type {string} */ (keywords.keys().next().value));
      } else if (args.length !== 0) {
        throw FlanRuntimeError.methodArgCount(ClassExec.NEW_METHOD, 0,
          args.length);
      }

      return null;
    }

    const level = ClassExec.#constructing.get(obj)?.get(superclass);

    if (level === undefined) {
      // The parser's checks guarantee `super(<args>)` is called only by a
      // constructor, as the object is made.
      throw FlanInternalError.unexpectedState('no construction under way');
    }

    level.run(args, keywords);
    return null;
  }

  /**
   * Gets the error for a reference which found `void` in a variable, if
   * that stands for a name of a run of definitions not yet evaluated (see
   * `FuncsExec`). Called only once a reference has found `void`.
   *
   * @param {Environment} env The environment the reference is in.
   * @param {string} name The name referred to.
   * @returns {?FlanRuntimeError} The error, or `null` if the variable is no
   *   such one.
   */
  static pendingErrorElseNull(env, name) {
    return PendingVariables.errorElseNull(env.variableElseNull(name));
  }

  /**
   * Makes an object's parts and methods, and gives them to it: a part of
   * each class from the topmost one defined by a class statement down to
   * the object's (its own given, the others made by their classes for
   * `receiver`), and its methods, flattened from the parts by its class's
   * table. The same for any object, a class as its metaclass's one object
   * included (see `FabricUserClass`).
   *
   * @param {FabricUserObject} obj The object.
   * @param {FabricUserClass} cls The object's class.
   * @param {BaseFabricValue} receiver What the parts' code is bound to as
   *   `this`: the object, or, for a metaclass's object, the class it is.
   * @param {Level|StaticLevel} own The class's own
   *   part.
   * @returns {Map<FabricUserClass, Level|StaticLevel>}
   *   The parts, by class, from the topmost class's down.
   */
  static #setUpParts(obj, cls, receiver, own) {
    /** @type {Map<FabricUserClass, Level|StaticLevel>} */
    const levels = new Map();

    for (const c of cls.levels) {
      levels.set(c, (c === cls)
        ? own
        : /** @type {Level|StaticLevel} */ (c.makeLevel(receiver)));
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (const [name, definer] of cls.methodTable) {
      methods.set(name, /** @type {FabricFunction} */ (
        /** @type {*} */ (levels.get(definer)).methods.get(name)));
    }

    obj.setUp(own.slots, methods, [...levels.values()]);
    return levels;
  }

  static {
    Object.freeze(this);
  }
}
