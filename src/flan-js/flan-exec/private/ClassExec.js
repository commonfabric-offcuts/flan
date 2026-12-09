import {
  FabricClass, FabricObject, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { FuncsExec } from '#p/FuncsExec';
import { PendingVariables } from '#p/PendingVariables';
import { Variable } from '#x/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */

/** @typedef {import('#x/Environment').Environment} Environment */

/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */

/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Variable>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: (args: Array<BaseFabricValue>,
 *     keywords: ReadonlyMap<string, BaseFabricValue>) => void,
 *   check: () => void, finish: ?(() => void),
 *   abandon: ?(() => void) }} Level
 * A class's part of an object being made (see `FabricUserClass`), with what
 * runs the class's construction on it (its initializers and constructor,
 * given the arguments), what checks, once the object is made, that its
 * instance variables are assigned, and (for a class with member classes)
 * what makes its member classes once the object is made (`finish`), or
 * gives up on making them if its construction fails (`abandon`).
 */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {{ name: string, opt: boolean }} VarExec
 * An instance or static variable, translated: its name, and whether it may
 * hold `void`.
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
 *   helpers: ReadonlyArray<FunctionExec|ClassExec> }} StaticsExec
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
   * @type {?FuncsExec} The member classes (not static ones), or `null` for
   * none: made for each object, once it is made (see {@link #makeLevel}).
   */
  #memberClasses;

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
   * @param {ReadonlyArray<FunctionExec|ClassExec>} helpers The helper
   *   functions and member classes.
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
    const helperFns = helpers.filter((h) => !(h instanceof ClassExec));
    const members   = helpers.filter((h) => (h instanceof ClassExec));

    this.#name      = name ?? FabricObject.ANONYMOUS_NAME;
    this.#iotaName  = name;
    this.#vars      = Object.freeze([...vars]);
    this.#simple    = simple;
    this.#construct = construct;
    this.#methods   = Object.freeze([...methods]);
    this.#helpers   = (helperFns.length === 0)
      ? null
      : new FuncsExec(helperFns, span);
    this.#memberClasses = (members.length === 0)
      ? null
      : new FuncsExec(members, span);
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

    // The class's `iota`, then its metaclass's, each taking the next
    // sequence number.
    const iota = iotaFactory.makeIota(this.#iotaName);

    try {
      cls = new FabricUserClass(iota, this.#name,
        this.#vars.map((v) => v.name), this.#final, construct,
        iotaFactory.makeIota((this.#iotaName === null)
          ? null
          : FabricClass.metaclassNameOf(this.#iotaName)),
        superclass, this.#methods.map((m) => /** @type {string} */ (m.name)),
        makeLevel,
        { finalMethods: this.#finalMethods, finalStatics: this.#finalStatics });
    } catch (e) {
      // A method a class over it declares `final`.
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    return cls;
  }

  /**
   * Sets up the class's static side, once the names of its run are all bound
   * (see the class's doc): its static variables' slots, its static helper
   * functions, and its static methods, flattened with those it inherits.
   * Gives what remains to do, to be done once every class of the run is this
   * far: the static constructor.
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

    for (const v of this.#staticVars) {
      // Each slot holds `void` until it is assigned, and is pending until
      // then.
      const slot = new ClassExec.#StaticSlot();

      slots.set(v.name, slot);
      PendingVariables.mark(slot, this.#name, v.name);
    }

    // The environment of the class's static code, with a given class as
    // `this`: the class, or (for its static methods it inherits) a class
    // under it.
    const envFor = (/** @type {FabricUserClass} */ thisClass) => {
      let cenv = env.with(Class.THIS_NAME, thisClass);

      if (this.#usesSuper) {
        cenv = cenv.with(Class.SUPER_NAME,
          /** @type {FabricClass} */ (cls.superclass));
      }

      for (const [name, slot] of slots) {
        cenv = cenv.withVariable(name, slot);
      }

      return (this.#staticHelpers === null)
        ? cenv
        : this.#staticHelpers.bind(cenv);
    };
    const cenv  = envFor(cls);
    const scope = { env: cenv };
    // The class's own static methods, each bound to a given class.
    const ownFor = (/** @type {FabricUserClass} */ receiver) => {
      const menv   = (receiver === cls) ? cenv : envFor(receiver);
      const mscope = (receiver === cls) ? scope : { env: menv };
      /** @type {Map<string, FabricFunction>} */
      const own    = new Map();

      for (const m of this.#staticMethods) {
        own.set(/** @type {string} */ (m.name), m.makeFunction(menv, mscope));
      }

      return own;
    };

    try {
      cls.checkStaticOverrides(
        this.#staticMethods.map((m) => /** @type {string} */ (m.name)));
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    const over    = cls.superclass;
    /** @type {Map<string, FabricFunction>} */
    const methods = new Map((over instanceof FabricUserClass)
      ? over.staticMethodsFor(cls)
      : []);

    for (const [name, method] of ownFor(cls)) {
      methods.set(name, method);
    }

    /** @type {Map<string, FabricFunction>} */
    const helpers = new Map();

    for (const name of this.#staticHelpers?.names ?? []) {
      helpers.set(name,
        /** @type {FabricFunction} */ (cenv.lookup(name)));
    }

    cls.setUp(slots, methods, helpers,
      (this.#staticMethods.length === 0) ? null : ownFor);

    const construct = this.#staticConstruct;

    if (construct === null) {
      // The parser's checks guarantee there are no static variables, which
      // only the static constructor assigns.
      return null;
    }

    PendingVariables.addCount(this.#staticVars.length);

    return () => {
      construct.makeFunction(cenv, scope).call([], null);

      for (const v of this.#staticVars) {
        if (PendingVariables.has(
          /** @type {Variable} */ (slots.get(v.name)))) {
          // The parser's checks guarantee every slot is assigned.
          throw FlanInternalError.unexpectedState(
            `static variable \`${v.name}\` not assigned`);
        }
      }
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
          && (!(value instanceof FabricUserClass) || value.isFinal)) {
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
      // a slot that may not from being read or left so.
      const slot = new Variable(null, true);

      slots.set(v.name, slot);
      env = env.withVariable(v.name, slot);
    }

    const members = this.#memberClasses;
    /** @type {?Array<Variable>} */
    let   pending = null;

    if (members !== null) {
      // The member classes are made once the object is made (see
      // `finish`), so that no code of theirs (a superclass expression, a
      // static constructor) runs on an object not yet made. Until then,
      // their names are pending, an error to read (which the parser's
      // checks keep the constructor from doing).
      const names = members.names;

      pending = PendingVariables.definitions(names);

      for (const [i, name] of names.entries()) {
        env = env.withVariable(name, pending[i]);
      }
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

    const settle = () => {
      for (const variable of /** @type {Array<Variable>} */ (pending)) {
        PendingVariables.settle(variable);
      }
    };

    return {
      cls, slots, methods,
      run:     (args, keywords) =>
        this.#runLevel(cls, env, scope, obj, args, keywords),
      check:   () => this.#checkLevel(slots),
      finish:  (members === null)
        ? null
        : () => {
          try {
            const made = members.bind(env);

            for (const [i, name] of members.names.entries()) {
              /** @type {Array<Variable>} */ (pending)[i].value =
                made.lookup(name);
            }
          } finally {
            settle();
          }
        },
      abandon: (members === null) ? null : settle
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

      try {
        level.run(args, keywords);
        level.check();
      } catch (e) {
        level.abandon?.();
        throw e;
      }

      level.finish?.();
      return obj;
    }

    /** @type {Map<FabricUserClass, Level>} */
    const levels = new Map();

    for (const c of classes) {
      levels.set(c, (c === cls)
        ? this.#makeLevel(cls, base, obj)
        : /** @type {Level} */ (c.makeLevel(obj)));
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (const [name, definer] of cls.methodTable) {
      methods.set(name, /** @type {FabricFunction} */ (
        /** @type {Level} */ (levels.get(definer)).methods.get(name)));
    }

    const own = /** @type {Level} */ (levels.get(cls));

    obj.setUp(own.slots, methods, [...levels.values()]);
    ClassExec.#constructing.set(obj, levels);

    try {
      own.run(args, keywords);

      for (const level of levels.values()) {
        level.check();
      }
    } catch (e) {
      for (const level of levels.values()) {
        level.abandon?.();
      }

      throw e;
    } finally {
      ClassExec.#constructing.delete(obj);
    }

    // The object is made; its member classes are made now, its topmost
    // class's first.
    for (const level of levels.values()) {
      level.finish?.();
    }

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
   * that is a static variable whose initializer has not yet run. Called only
   * once a reference has found `void`.
   *
   * @param {Environment} env The environment the reference is in.
   * @param {string} name The name referred to.
   * @returns {?FlanRuntimeError} The error, or `null` if the variable is no
   *   such static variable.
   */
  static pendingErrorElseNull(env, name) {
    return PendingVariables.errorElseNull(env.variableElseNull(name));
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
    return PendingVariables.errorElseNull(slot);
  }

  /**
   * A static variable's slot: a variable which holds `void` until it is
   * assigned, and is pending until then (see `PendingVariables`), whatever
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

      PendingVariables.settle(this);
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
