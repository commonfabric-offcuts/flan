import { FabricBoolean, FabricObject, FabricPickle }
  from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { OwnlessFunctions } from '#p/OwnlessFunctions';
import { Block } from '#x/Block';
import { ClassVar } from '#x/ClassVar';
import { Function as FunctionNode } from '#x/Function';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {import('#x/FreeVariables').FlanNode} FlanExpression
 * An expression, as a class's superclass is.
 */

/**
 * @typedef {{ staticVars?: ReadonlyArray<ClassVar>,
 *   staticConstructor?: ?FlanFunction,
 *   staticMethods?: ReadonlyArray<FlanFunction>,
 *   staticFuncs?: ReadonlyArray<FlanFunction>,
 *   finalMethods?: ReadonlyArray<string>,
 *   staticFinalMethods?: ReadonlyArray<string> }} ClassStatics
 * A class's static members, for {@link Class.of}: its static variables, its
 * static constructor (one with an empty body if omitted or `null`), its
 * static methods, and its static helper functions, each list empty if
 * omitted. Also (though not static members) the names of
 * its methods declared `final` (`finalMethods`), and of its static methods
 * declared so (`staticFinalMethods`), each a name of one of its methods of
 * that side, none if omitted.
 */

/**
 * A class, per the manual's page on Flan classes: `class <name> {
 * <members> }` or `class <name> extends <superclass> { <members> }`, which
 * makes a class, under the class its superclass expression (`superclass`)
 * gives (which the parser makes a reference to `Object`, bound as any name
 * is, for a class with no `extends`). As a class statement it binds its
 * name, as a function statement binds a function's: it stands among a
 * block's `funcs`, so that the classes and functions of one run may refer
 * to each other. Anywhere else it is a class expression, as a `Function` is
 * a function expression: evaluated where it stands, to the class, its name
 * (if any) bound in its own code only. A class with no name (a class
 * expression's may be omitted) is named `(anonymous)` (see {@link
 * #ownName}). Its members:
 *
 * * Its instance variables (`instanceVars`), the `const` and `let`
 *   declarations of its body: the state every object of the class has,
 *   named bare in the class's code. Among them, marked `memberClass`, are
 *   its member classes' slots: a member class (`class <name> { ... }` in
 *   the body, not a static one) is made for each object by its
 *   constructor, an assignment of its slot whose value is the `Class`,
 *   among the initializers in the order of the class's text; its code has
 *   the object's instance variables and helper functions in scope, as a
 *   helper function's does.
 * * Its constructor (`instanceConstructor`), a `Function` with no name,
 *   which every class has: what `new` runs on a fresh object, which is its
 *   instance variables' initializers (each an assignment of its variable,
 *   in the order the variables are declared) and then the body of the
 *   class's `constructor`. It calls the superclass's construction,
 *   `super(<args>)`, exactly once on every path: the parser writes that
 *   call in where the text does not (`super()`, after the initializers),
 *   and makes the constructor of a class whose text has none (which takes
 *   any arguments, and passes them all to `super(...)`). The parser
 *   renames a parameter of the text's `constructor` named like an instance
 *   variable, and assigns the variable from it first thing; no parameter of
 *   this function has an instance variable's name.
 * * Its methods (`instanceMethods`), each a named `Function`: what its objects
 *   answer to, by name.
 * * Its helper functions (`instanceFuncs`), each a named `Function`:
 *   functions bound to each object, which the class's code calls by name.
 * * The names of its methods declared `final` (`finalMethods`), which no
 *   class under it may define.
 * * Its static members: its static variables (`staticVars`, the `static
 *   const` and `static let` declarations), among them, marked
 *   `memberClass`, its static member classes' slots; its static constructor
 *   (`staticConstructor`), a `Function` with no name and no parameters,
 *   which every class has (its body empty if there is nothing to run):
 *   what runs as a class's part of it is made, which is its static
 *   variables' initializers (each an assignment of its variable), its
 *   static member classes' making (each an assignment of its slot whose
 *   value is the `Class`), and its static blocks (`static { ... }`, each a
 *   block), in the order the class's text has them; its static methods
 *   (`staticMethods`, methods of the class object), those declared `final`
 *   named in `staticFinalMethods`; and its static helper functions
 *   (`staticFuncs`). A class has a part of its own and of each class over
 *   it, defined by a class statement (as an object of it has), each with
 *   its own static variables, made by running that class's static
 *   constructor with `this` the class.
 *
 * In the code of the constructor, the methods, and the helper functions,
 * `this` is the object (a reference to the name `this`), and an instance
 * variable's or a helper function's name refers to it. In the class's
 * static code (its static constructor, its static methods, and its static
 * helper functions), `this` is the class, and a static variable's or a
 * static helper function's name refers to it. What the
 * parser and the AST reader check of a class (that every instance variable
 * is assigned exactly once by its constructor, and every static variable by
 * its static constructor, among other things) is `ClassChecks`'s.
 *
 * As a value, it is the pickle `core.flan.ast.Class@1 { name?, doc?, final?,
 * superclass, instanceVars?, instanceConstructor, instanceMethods?,
 * finalMethods?, instanceFuncs?, staticVars?, staticConstructor,
 * staticMethods?, staticFinalMethods?, staticFuncs? }` (see the manual's page
 * on Flan AST types), whose `finalMethods` and `staticFinalMethods` are arrays
 * of `symbol`s, there only if not empty; whose `name`, a `symbol`, is
 * absent for an anonymous class; whose `final`, the `boolean` `true`, is there
 * only for a class declared `final`; whose `superclass` is an expression;
 * whose `instanceVars` and `staticVars` are arrays of `ClassVar`s; whose
 * `unused`, the `boolean` `true`, is there only for a class statement marked
 * unused; and whose lists are there only if not empty. Make one with
 * {@link Class.of}.
 */
export class Class extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The name, or `null` for an anonymous class. */
  #name;

  /** @type {ReadonlyArray<ClassVar>} The instance variables. */
  #instanceVars;

  /** @type {FlanFunction} The constructor. */
  #instanceConstructor;

  /** @type {ReadonlyArray<FlanFunction>} The methods. */
  #instanceMethods;

  /** @type {ReadonlyArray<FlanFunction>} The helper functions. */
  #instanceFuncs;

  /** @type {ReadonlyArray<string>} The names of the `final` methods. */
  #finalMethods;

  /**
   * @type {ReadonlyArray<string>} The names of the `final` static methods.
   */
  #staticFinalMethods;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {boolean} Whether the class statement is marked unused. */
  #unused;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /**
   * @type {FlanExpression} The superclass expression.
   */
  #superclass;

  /** @type {ReadonlyArray<ClassVar>} The static variables. */
  #staticVars;

  /** @type {FlanFunction} The static constructor. */
  #staticConstructor;

  /** @type {ReadonlyArray<FlanFunction>} The static methods. */
  #staticMethods;

  /**
   * @type {ReadonlyArray<FlanFunction>} The static helper functions.
   */
  #staticFuncs;

  /**
   * Constructs an instance. Use {@link Class.of} rather than calling this
   * directly.
   *
   * @param {?string} name The name, or `null` for an anonymous class.
   * @param {ReadonlyArray<ClassVar>} instanceVars The instance variables.
   * @param {FlanFunction} instanceConstructor The constructor.
   * @param {ReadonlyArray<FlanFunction>} instanceMethods The methods, each
   *   named.
   * @param {ReadonlyArray<FlanFunction>} instanceFuncs The helper
   *   functions, each named.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [isFinal] Whether the class is declared `final`.
   * @param {?string} [doc] The doc comment's text, or `null` for none.
   * @param {?ClassStatics} [statics] The static members, or `null` (the
   *   default) for none (and a static constructor with an empty body).
   * @param {?FlanExpression} [superclass] The superclass expression, which
   *   must be given (a class's superclass is required), though the argument
   *   comes after optional ones.
   * @param {boolean} [unused] Whether the class statement is marked unused
   *   (`false` by default); only a named class may be.
   */
  constructor(name, instanceVars, instanceConstructor, instanceMethods,
      instanceFuncs, span = null,
      isFinal = false, doc = null, statics = null, superclass = null,
      unused = false) {
    if ((name !== null) && (typeof name !== 'string')) {
      throw FlanArgError.mustBe('name', 'string or null');
    } else if ((instanceConstructor?.kind !== 'function')
        || (instanceConstructor.name !== null)) {
      throw FlanArgError.mustBe('instanceConstructor',
        'Function with no name');
    } else if (!Class.#isNamedFunctions(instanceMethods)) {
      throw FlanArgError.mustBe('instanceMethods',
        'Array<Function>, each named');
    } else if (!Class.#isNamedFunctions(instanceFuncs)) {
      throw FlanArgError.mustBe('instanceFuncs',
        'Array<Function>, each named');
    } else if (typeof isFinal !== 'boolean') {
      throw FlanArgError.mustBe('isFinal', 'boolean');
    } else if ((typeof unused !== 'boolean') || (unused && (name === null))) {
      throw FlanArgError.mustBe('unused', 'boolean, `false` without a name');
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    } else if ((statics !== null) && (typeof statics !== 'object')) {
      throw FlanArgError.mustBe('statics', 'object|null');
    } else if ((superclass === null)
        || (typeof (/** @type {*} */ (superclass)).kind !== 'string')) {
      throw FlanArgError.mustBe('superclass', 'expression');
    }

    const {
      staticVars = [], staticMethods = [], staticFuncs = [],
      finalMethods = [], staticFinalMethods = []
    } = statics ?? {};
    const staticConstructor = statics?.staticConstructor
      ?? FunctionNode.of(null, [], Block.of([], null, null), null, null, true);

    if ((staticConstructor?.kind !== 'function')
        || (staticConstructor.name !== null)
        || (staticConstructor.params.length !== 0)) {
      throw FlanArgError.mustBe('statics.staticConstructor',
        'Function with no name and no parameters');
    } else if (!Class.#isNamedFunctions(staticMethods)) {
      throw FlanArgError.mustBe('statics.staticMethods',
        'Array<Function>, each named');
    } else if (!Class.#isNamedFunctions(staticFuncs)) {
      throw FlanArgError.mustBe('statics.staticFuncs',
        'Array<Function>, each named');
    }

    const theFinals       = Class.#checkFinals(finalMethods, instanceMethods,
      'statics.finalMethods');
    const theStaticFinals = Class.#checkFinals(staticFinalMethods,
      staticMethods, 'statics.staticFinalMethods');

    const theVars       =
      Class.#checkVars(instanceVars, 'instanceVars');
    const theStaticVars =
      Class.#checkVars(staticVars, 'statics.staticVars');
    const theStaticMeth = Object.freeze([...staticMethods]);
    const theStaticFns  = Object.freeze([...staticFuncs]);
    const theMethods = Object.freeze([...instanceMethods]);
    const theFuncs   = Object.freeze([...instanceFuncs]);
    const theSpan    = AstPayload.spanOf(span);
    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields     = [];

    if (name !== null) {
      fields.push(['name', AstPayload.symbol(name)]);
    }

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (isFinal) {
      fields.push(['final', FabricBoolean.TRUE]);
    }

    fields.push(['superclass',
      /** @type {import('@this/data-model').BaseFabricValue} */ (
        /** @type {*} */ (superclass))]);

    if (theVars.length !== 0) {
      fields.push(['instanceVars', AstPayload.array(theVars)]);
    }

    fields.push(['instanceConstructor', instanceConstructor]);

    if (theMethods.length !== 0) {
      fields.push(['instanceMethods', AstPayload.array(theMethods)]);
    }

    if (theFinals.length !== 0) {
      fields.push(['finalMethods',
        AstPayload.array(theFinals.map((n) => AstPayload.symbol(n)))]);
    }

    if (theFuncs.length !== 0) {
      fields.push(['instanceFuncs', AstPayload.array(theFuncs)]);
    }

    if (theStaticVars.length !== 0) {
      fields.push(['staticVars', AstPayload.array(theStaticVars)]);
    }

    fields.push(['staticConstructor', staticConstructor]);

    if (theStaticMeth.length !== 0) {
      fields.push(['staticMethods', AstPayload.array(theStaticMeth)]);
    }

    if (theStaticFinals.length !== 0) {
      fields.push(['staticFinalMethods',
        AstPayload.array(theStaticFinals.map((n) => AstPayload.symbol(n)))]);
    }

    if (theStaticFns.length !== 0) {
      fields.push(['staticFuncs', AstPayload.array(theStaticFns)]);
    }

    if (unused) {
      fields.push(['unused', FabricBoolean.TRUE]);
    }

    super(Class.TAG, AstPayload.payload(fields, theSpan));

    this.#name            = name;
    this.#instanceVars    = theVars;
    this.#instanceMethods = theMethods;
    this.#instanceFuncs   = theFuncs;
    this.#final           = isFinal;
    this.#unused          = unused;
    this.#doc             = doc;
    this.#span            = theSpan;
    this.#superclass      = superclass;

    this.#instanceConstructor = instanceConstructor;

    this.#staticVars        = theStaticVars;
    this.#staticConstructor = staticConstructor;
    this.#staticMethods     = theStaticMeth;
    this.#staticFuncs       = theStaticFns;

    this.#finalMethods       = theFinals;
    this.#staticFinalMethods = theStaticFinals;

    for (const f of [instanceConstructor, staticConstructor, ...theMethods,
      ...theFuncs, ...theStaticMeth, ...theStaticFns]) {
      // Its function members bind no names of their own in their
      // expressions. (A member class binds its own name in its code, as any
      // class does.)
      if (f.kind === 'function') {
        OwnlessFunctions.note(/** @type {FlanFunction} */ (f));
      }
    }
  }

  //
  // Instance members
  //

  /** @returns {FlanFunction} The constructor. */
  get instanceConstructor() {
    return this.#instanceConstructor;
  }

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /**
   * @returns {boolean} Whether the class has any static members (static
   * variables, a static constructor with something to run, static methods,
   * or static helper functions).
   */
  get hasStatics() {
    return (this.#staticVars.length !== 0)
      || !Class.isEmptyFunction(this.#staticConstructor)
      || (this.#staticMethods.length !== 0)
      || (this.#staticFuncs.length !== 0);
  }

  /** @returns {ReadonlyArray<string>} The names of the `final` methods. */
  get finalMethods() {
    return this.#finalMethods;
  }

  /**
   * @returns {ReadonlyArray<FlanFunction>} The helper functions.
   */
  get instanceFuncs() {
    return this.#instanceFuncs;
  }

  /** @returns {ReadonlyArray<FlanFunction>} The methods. */
  get instanceMethods() {
    return this.#instanceMethods;
  }

  /** @returns {ReadonlyArray<ClassVar>} The instance variables. */
  get instanceVars() {
    return this.#instanceVars;
  }

  /** @returns {boolean} Whether the class is declared `final`. */
  get isFinal() {
    return this.#final;
  }

  /**
   * @returns {boolean} Whether the class statement is marked unused: its name
   * bound and, on purpose, never used.
   */
  get unused() {
    return this.#unused;
  }

  /** @returns {'class'} The kind of node this is. */
  get kind() {
    return 'class';
  }

  /** @returns {?string} The name, or `null` for an anonymous class. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {string} The name the class has, and its own code binds: its
   * `name`, or `(anonymous)` for an anonymous class.
   */
  get ownName() {
    return this.#name ?? FabricObject.ANONYMOUS_NAME;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {FlanFunction} The static constructor. */
  get staticConstructor() {
    return this.#staticConstructor;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the `final` static
   * methods.
   */
  get staticFinalMethods() {
    return this.#staticFinalMethods;
  }

  /**
   * @returns {ReadonlyArray<FlanFunction>} The static helper functions.
   */
  get staticFuncs() {
    return this.#staticFuncs;
  }

  /** @returns {ReadonlyArray<FlanFunction>} The static methods. */
  get staticMethods() {
    return this.#staticMethods;
  }

  /** @returns {ReadonlyArray<ClassVar>} The static variables. */
  get staticVars() {
    return this.#staticVars;
  }

  /** @returns {FlanExpression} The superclass expression. */
  get superclass() {
    return this.#superclass;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word which begins a class statement; and, in an
   * object's code, the name the class whose body the code is in (the
   * nearest) is bound under, as the target of the calls `class.<name>`
   * (see `ClassRefs`), which a program writes it only in.
   */
  static KEYWORD = 'class';

  /** @type {string} The word which begins a constructor. */
  static CONSTRUCTOR_WORD = 'constructor';

  /** @type {string} The word which introduces a class's superclass. */
  static EXTENDS_KEYWORD = 'extends';

  /** @type {string} The word which marks a class `final`. */
  static FINAL_KEYWORD = 'final';

  /**
   * @type {string} Prefix for the made-up name of a constructor parameter
   * renamed because it shares a name with an instance variable (e.g.
   * `param x`, or `param x 2` if `param x` is written in the text).
   */
  static PARAM_PREFIX = 'param ';

  /** @type {string} The word which begins a public method. */
  static PUBLIC_KEYWORD = 'public';

  /**
   * @type {string} The word which begins a static member of a class's body
   * (`static const`, `static fn`, `static public`, and a static block,
   * `static { ... }`).
   */
  static STATIC_KEYWORD = 'static';

  /** @type {string} The name `this` is bound under. */
  static THIS_NAME = 'this';

  /**
   * @type {string} The word which, in the code of a class with a superclass,
   * reaches the superclass's side of the object (or of the class): the
   * target of `super(<args>)`, the call of the superclass's construction
   * (the method `op new`, see {@link #SUPER_CONSTRUCT_METHOD}), and of
   * `super.<name>`, a call of the superclass's method. The name the
   * superclass is bound under in that code.
   */
  static SUPER_NAME = 'super';

  /**
   * @type {string} The name of the method `super(<args>)` calls on `super`:
   * `op new`, as `new <class>(<args>)` calls on a class; on `super`, it runs
   * the superclass's construction on the object being made.
   */
  static SUPER_CONSTRUCT_METHOD = 'op new';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Class');

  /**
   * Tells whether a function's body is an empty block (with no statements,
   * declarations, result, or breaker), as a class's static constructor is
   * when the class has nothing for it to run.
   *
   * @param {FlanFunction} func The function.
   * @returns {boolean} Whether its body is empty.
   */
  static isEmptyFunction(func) {
    const body = /** @type {*} */ (func.expr);

    return (body.kind === 'block') && (body.statements.length === 0)
      && (body.result === null) && (body.breaker === null)
      && (body.vars.length === 0) && (body.funcs.length === 0);
  }

  /**
   * Makes a class statement.
   *
   * @param {?string} name The name, or `null` for an anonymous class.
   * @param {ReadonlyArray<ClassVar>} instanceVars The instance variables.
   * @param {FlanFunction} instanceConstructor The constructor.
   * @param {ReadonlyArray<FlanFunction>} instanceMethods The methods, each
   *   named.
   * @param {ReadonlyArray<FlanFunction>} instanceFuncs The helper
   *   functions, each named.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [isFinal] Whether the class is declared `final`.
   * @param {?string} [doc] The doc comment's text, or `null` for none.
   * @param {?ClassStatics} [statics] The static members, or `null` (the
   *   default) for none (and a static constructor with an empty body).
   * @param {?FlanExpression} [superclass] The superclass expression, which
   *   must be given (a class's superclass is required), though the argument
   *   comes after optional ones.
   * @param {boolean} [unused] Whether the class statement is marked unused
   *   (`false` by default).
   * @returns {Class} The node.
   */
  static of(name, instanceVars, instanceConstructor, instanceMethods,
      instanceFuncs, span = null,
      isFinal = false, doc = null, statics = null, superclass = null,
      unused = false) {
    return new Class(
      name, instanceVars, instanceConstructor, instanceMethods,
      instanceFuncs, span, isFinal, doc,
      statics, superclass, unused);
  }

  /**
   * Finds the original written names of any constructor parameters renamed
   * because they share a name with an instance variable (see
   * {@link #PARAM_PREFIX}). Inspects the leading desugared `VarSet` statements
   * in the constructor's body (`<ivar> = <renamedParam>`), returning a map from
   * each renamed parameter's AST name to its original instance-variable name,
   * or `null` if none were renamed.
   *
   * @param {FlanFunction} ctor The class's instance constructor.
   * @param {ReadonlyArray<ClassVar>} instanceVars The class's instance
   *   variables.
   * @returns {?ReadonlyMap<string, string>} The map from renamed parameter
   *   name to original name, or `null` if none.
   */
  static renamedParamOriginals(ctor, instanceVars) {
    const body = /** @type {*} */ (ctor.expr);

    if ((body.kind !== 'block') || (body.result === null)
        || (body.statements.length === 0)) {
      return null;
    }

    const ivars = new Set(instanceVars
      .filter((v) => !v.memberClass)
      .map((v) => v.name));

    if (ivars.size === 0) {
      return null;
    }

    const paramNames = new Set(ctor.params
      .filter((p) => (p.name !== null) && (p.key === null))
      .map((p) => /** @type {string} */ (p.name)));

    if (paramNames.size === 0) {
      return null;
    }

    const hasSpans  = (ctor.span !== null);
    /** @type {?Map<string, string>} */
    let   originals = null;

    for (const st of body.statements) {
      if ((st.kind !== 'varSet') || (st.expr.kind !== 'varRef')) {
        break;
      }

      if (hasSpans && ((st.span !== null) || (st.expr.span !== null))) {
        break;
      }

      const varName   = st.name;
      const paramName = st.expr.name;

      if (ivars.has(varName) && paramNames.has(paramName)
          && Class.#isRenamedParamFor(paramName, varName)) {
        originals ??= new Map();
        originals.set(paramName, varName);
      }
    }

    return originals;
  }

  /**
   * Checks the instance variables or the static variables, and gives them
   * frozen.
   *
   * @param {*} vars The variables.
   * @param {string} argName The name of the argument, for an error.
   * @returns {ReadonlyArray<ClassVar>} The same, checked and frozen.
   */
  static #checkVars(vars, argName) {
    const what = 'array of `ClassVar`, no name twice';

    if (!Array.isArray(vars)) {
      throw FlanArgError.mustBe(argName, what);
    }

    const names = new Set();

    for (const v of vars) {
      if (!(v instanceof ClassVar) || names.has(v.name)) {
        throw FlanArgError.mustBe(argName, what);
      }

      names.add(v.name);
    }

    return Object.freeze([...vars]);
  }

  /**
   * Checks the names of a side's `final` methods: an array of distinct
   * strings, each a name of one of that side's methods.
   *
   * @param {*} names The names.
   * @param {ReadonlyArray<FlanFunction>} methods The side's methods.
   * @param {string} argName The name of the argument, for an error.
   * @returns {ReadonlyArray<string>} The names, checked and frozen.
   */
  static #checkFinals(names, methods, argName) {
    const methodNames = new Set(methods.map((m) => m?.name));

    if (!Array.isArray(names)
        || !names.every((n) => (typeof n === 'string') && methodNames.has(n))
        || (new Set(names).size !== names.length)) {
      throw FlanArgError.mustBe(argName,
        'Array<string>, each the name of a method, no name twice');
    }

    return Object.freeze([...names]);
  }

  /**
   * Tells whether `paramName` has the made-up form produced when renaming a
   * constructor parameter named `varName`: `param <varName>` or
   * `param <varName> <n>` with `n >= 2`.
   *
   * @param {string} paramName The parameter's AST name.
   * @param {string} varName The instance variable's name.
   * @returns {boolean} Whether `paramName` is a renamed form of `varName`.
   */
  static #isRenamedParamFor(paramName, varName) {
    const base = `${Class.PARAM_PREFIX}${varName}`;

    if (paramName === base) {
      return true;
    }

    if (!paramName.startsWith(`${base} `)) {
      return false;
    }

    const suffix = paramName.slice(base.length + 1);

    return /^[1-9][0-9]*$/.test(suffix) && (Number(suffix) >= 2);
  }

  /**
   * Tells whether something is an array of named `Function`s.
   *
   * @param {*} list The something.
   * @returns {boolean} Whether it is.
   */
  static #isNamedFunctions(list) {
    return Array.isArray(list)
      && list.every((f) => (f?.kind === 'function') && (f.name !== null));
  }

  static {
    Object.freeze(this);
  }
}
