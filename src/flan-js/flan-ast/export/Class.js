import { FabricBoolean, FabricPickle } from '@this/data-model';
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
 *   finalMethodNames?: ReadonlyArray<string>,
 *   staticFinalMethodNames?: ReadonlyArray<string> }} ClassStatics
 * A class's static members, for {@link Class.of}: its static variables, its
 * static constructor (one with an empty body if omitted or `null`), its
 * static methods, and its static helper functions, each list empty if
 * omitted. Also (though not static members) the names of its methods
 * declared `final` (`finalMethodNames`), and of its static methods declared
 * so (`staticFinalMethodNames`), each a name of one of its methods of that
 * side, none if omitted.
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
 * expression's may be omitted) binds none. Its members:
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
 *   renames an argument of the text's `constructor` named like an instance
 *   variable, and assigns the variable from it first thing; no argument of
 *   this function has an instance variable's name.
 * * Its methods (`instanceMethods`), each a named `Function`: the methods of
 *   its objects, by name.
 * * Its helper functions (`instanceFuncs`), each a named `Function`:
 *   functions bound to each object, which the class's code calls by name.
 * * The names of its methods declared `final` (`finalMethodNames`), which no
 *   class under it may define.
 * * Its static members: its static variables (`staticVars`, the `static
 *   const` and `static let` declarations), among them, marked
 *   `memberClass`, its static member classes' slots; its static constructor
 *   (`staticConstructor`), a `Function` with no name and no arguments,
 *   which every class has (its body empty if there is nothing to run):
 *   what runs as a class's part of it is made, which is its static
 *   variables' initializers (each an assignment of its variable) and its
 *   static member classes' making (each an assignment of its slot whose
 *   value is the `Class`), in the order the class's text has them, followed
 *   by its static block (`static { ... }`), if it has one; its static methods
 *   (`staticMethods`, methods of the class object), those declared `final`
 *   named in `staticFinalMethodNames`; and its static helper functions
 *   (`staticFuncs`). A class has a part of its own and of each class over
 *   it, defined by a class statement (as an object of it has), each with
 *   its own static variables, made by running that class's static
 *   constructor with `this` the class.
 *
 * In the code of the constructor, the methods, and the helper functions,
 * `this` is the object (a reference to the name `class this`; see
 * {@link Class.THIS_NAME}), and an instance variable's or a helper function's
 * name refers to it. In the class's static code (its static constructor, its
 * static methods, and its static helper functions), `this` is the class, and a
 * static variable's or a static helper function's name refers to it. What the
 * parser and the AST reader check of a class (that every instance variable
 * is assigned exactly once by its constructor, and every static variable by
 * its static constructor, among other things) is `ClassChecks`'s.
 *
 * As a value, it is the pickle `core.flan.ast.Class@1 { id?, doc?, final?,
 * superclass, instanceVars?, instanceConstructor, instanceMethods?,
 * finalMethodNames?, instanceFuncs?, staticVars?, staticConstructor,
 * staticMethods?, staticFinalMethodNames?, staticFuncs? }` (see the manual's
 * page on Flan AST types), whose `finalMethodNames` and
 * `staticFinalMethodNames` are arrays of `symbol`s, there only if not
 * empty; whose `id`, a `symbol`, is absent for an anonymous class; whose
 * `final`, the `boolean` `true`, is there only for a class declared
 * `final`; whose `superclass` is an expression;
 * whose `instanceVars` and `staticVars` are arrays of `ClassVar`s; whose
 * `unused`, the `boolean` `true`, is there only for a class statement marked
 * unused; and whose lists are there only if not empty. Make one with
 * {@link Class.of}.
 */
export class Class extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The id, or `null` for an anonymous class. */
  #id;

  /** @type {ReadonlyArray<ClassVar>} The instance variables. */
  #instanceVars;

  /** @type {FlanFunction} The constructor. */
  #instanceConstructor;

  /** @type {ReadonlyArray<FlanFunction>} The methods. */
  #instanceMethods;

  /** @type {ReadonlyArray<FlanFunction>} The helper functions. */
  #instanceFuncs;

  /** @type {ReadonlyArray<string>} The names of the `final` methods. */
  #finalMethodNames;

  /**
   * @type {ReadonlyArray<string>} The names of the `final` static methods.
   */
  #staticFinalMethodNames;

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
   * @param {?string} id The id, or `null` for an anonymous class.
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
  constructor(id, instanceVars, instanceConstructor, instanceMethods,
      instanceFuncs, span = null,
      isFinal = false, doc = null, statics = null, superclass = null,
      unused = false) {
    if ((id !== null) && (typeof id !== 'string')) {
      throw FlanArgError.mustBe('id', 'string or null');
    } else if ((instanceConstructor?.kind !== 'function')
        || (instanceConstructor.shownName !== null)
        || (instanceConstructor.resultGuard !== null)) {
      throw FlanArgError.mustBe('instanceConstructor',
        'Function with no id or name, and no resultGuard');
    } else if (!Class.#isMethods(instanceMethods)) {
      throw FlanArgError.mustBe('instanceMethods',
        'Array<Function>, each with a name');
    } else if (!Class.#isHelpers(instanceFuncs)) {
      throw FlanArgError.mustBe('instanceFuncs',
        'Array<Function>, each with an id');
    } else if (typeof isFinal !== 'boolean') {
      throw FlanArgError.mustBe('isFinal', 'boolean');
    } else if ((typeof unused !== 'boolean') || (unused && (id === null))) {
      throw FlanArgError.mustBe('unused', 'boolean, `false` without an id');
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
      finalMethodNames = [], staticFinalMethodNames = []
    } = statics ?? {};
    const staticConstructor = statics?.staticConstructor
      ?? FunctionNode.of(null, [], Block.of([], null, null), null, null, true);

    if ((staticConstructor?.kind !== 'function')
        || (staticConstructor.shownName !== null)
        || (staticConstructor.args.length !== 0)
        || (staticConstructor.resultGuard !== null)) {
      throw FlanArgError.mustBe('statics.staticConstructor',
        'Function with no id or name, no arguments, and no resultGuard');
    } else if (!Class.#isMethods(staticMethods)) {
      throw FlanArgError.mustBe('statics.staticMethods',
        'Array<Function>, each with a name');
    } else if (!Class.#isHelpers(staticFuncs)) {
      throw FlanArgError.mustBe('statics.staticFuncs',
        'Array<Function>, each with an id');
    }

    const theFinals       = Class.#checkFinals(finalMethodNames,
      instanceMethods, 'statics.finalMethodNames');
    const theStaticFinals = Class.#checkFinals(staticFinalMethodNames,
      staticMethods, 'statics.staticFinalMethodNames');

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

    if (id !== null) {
      fields.push(['id', AstPayload.symbol(id)]);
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
      fields.push(['finalMethodNames',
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
      fields.push(['staticFinalMethodNames',
        AstPayload.array(theStaticFinals.map((n) => AstPayload.symbol(n)))]);
    }

    if (theStaticFns.length !== 0) {
      fields.push(['staticFuncs', AstPayload.array(theStaticFns)]);
    }

    if (unused) {
      fields.push(['unused', FabricBoolean.TRUE]);
    }

    super(Class.TAG, AstPayload.payload(fields, theSpan));

    this.#id              = id;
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

    this.#finalMethodNames       = theFinals;
    this.#staticFinalMethodNames = theStaticFinals;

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
  get finalMethodNames() {
    return this.#finalMethodNames;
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

  /**
   * @returns {?string} The id, which the class's own code binds to it; or
   * `null` for an anonymous class, whose code binds none.
   */
  get id() {
    return this.#id;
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
  get staticFinalMethodNames() {
    return this.#staticFinalMethodNames;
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
   * object's code, which refers to the class whose body the code is in (the
   * nearest), as the target of the calls `class.<name>` (see `ClassRefs`), the
   * only place where a program writes it so.
   */
  static KEYWORD = 'class';

  /** @type {string} The word which begins a constructor. */
  static CONSTRUCTOR_WORD = 'constructor';

  /** @type {string} The word which introduces a class's superclass. */
  static EXTENDS_KEYWORD = 'extends';

  /** @type {string} The word which marks a class `final`. */
  static FINAL_KEYWORD = 'final';

  /** @type {string} The word which begins a public method. */
  static PUBLIC_KEYWORD = 'public';

  /**
   * @type {string} The word which begins a static member of a class's body
   * (`static const`, `static fn`, `static public`, and a static block,
   * `static { ... }`).
   */
  static STATIC_KEYWORD = 'static';

  /**
   * @type {string} The word which, in a class's code, refers to the object (or
   * in its static code, the class) which the code is running for.
   */
  static THIS_KEYWORD = 'this';

  /**
   * @type {string} The name which `this` refers to, bound in a class's code.
   * It is neither an identifier nor a reserved word, as with the names of
   * breakers (see `Block.breakerNameOf()`), so a program's own `#ident("this")`
   * is another variable.
   */
  static THIS_NAME = `${Class.KEYWORD} ${Class.THIS_KEYWORD}`;

  /**
   * @type {string} The name which `class` refers to in `class.<name>`, bound in
   * an object's code, of the kind that {@link #THIS_NAME} is.
   */
  static CLASS_NAME = `${Class.KEYWORD} ${Class.KEYWORD}`;

  /**
   * @type {string} The word which, in the code of a class with a superclass,
   * reaches the superclass's side of the object (or of the class): the
   * target of `super(<args>)`, the call of the superclass's construction
   * (the method `op new`, see {@link #SUPER_CONSTRUCT_METHOD}), and of
   * `super.<name>`, a call of the superclass's method. It is the name of no
   * binding there.
   */
  static SUPER_KEYWORD = 'super';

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
      && (body.result === null) && (body.breakerName === null)
      && (body.vars.length === 0) && (body.funcs.length === 0);
  }

  /**
   * Makes a class statement.
   *
   * @param {?string} id The id, or `null` for an anonymous class.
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
  static of(id, instanceVars, instanceConstructor, instanceMethods,
      instanceFuncs, span = null,
      isFinal = false, doc = null, statics = null, superclass = null,
      unused = false) {
    return new Class(
      id, instanceVars, instanceConstructor, instanceMethods,
      instanceFuncs, span, isFinal, doc,
      statics, superclass, unused);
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
    const what = 'array of `ClassVar`, no id twice';

    if (!Array.isArray(vars)) {
      throw FlanArgError.mustBe(argName, what);
    }

    const ids = new Set();

    for (const v of vars) {
      if (!(v instanceof ClassVar) || ids.has(v.id)) {
        throw FlanArgError.mustBe(argName, what);
      }

      ids.add(v.id);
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
   * Tells whether something is an array of helper functions: `Function`s, each
   * with an id.
   *
   * @param {*} list The something.
   * @returns {boolean} Whether it is.
   */
  static #isHelpers(list) {
    return Array.isArray(list)
      && list.every((f) => (f?.kind === 'function') && (f.id !== null));
  }

  /**
   * Tells whether something is an array of methods: `Function`s, each with a
   * name.
   *
   * @param {*} list The something.
   * @returns {boolean} Whether it is.
   */
  static #isMethods(list) {
    return Array.isArray(list)
      && list.every((f) => (f?.kind === 'function') && (f.name !== null));
  }

  static {
    Object.freeze(this);
  }
}
