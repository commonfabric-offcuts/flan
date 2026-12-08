import { FabricBoolean, FabricPickle, FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {{ name: string, opt?: boolean, expr?: FlanExpression,
 *   doc?: string }} ClassVar
 * One instance variable of a class: its name; whether it may hold `void`
 * (`const ?x`); its initializer, if it has one; and its doc comment's text,
 * if it has one and the parser kept it.
 */

/**
 * A class statement, per the manual's page on Flan classes:
 * `class <name> { <members> }`, which defines a class, under `Object`, and
 * binds its name, as a function statement binds a function's: it stands
 * among a block's `funcs`, so that the classes and functions of one run may
 * refer to each other. Its members:
 *
 * * Its instance variables (`vars`), the `const` declarations of its body,
 *   each with an optional initializer: the state every object of the class
 *   has, named bare in the class's code.
 * * Its constructor (`construct`), a `Function` with no name, or none: what
 *   `new` runs on a fresh object. A parameter of it named like an instance
 *   variable without an initializer is that variable.
 * * Its methods (`methods`), each a named `Function`: what its objects
 *   answer to, by name.
 * * Its helper functions (`funcs`), each a named `Function`: functions bound
 *   to each object, which the class's code calls by name.
 *
 * In the code of the constructor, the methods, and the helper functions,
 * `this` is the object (a reference to the name `this`), and an instance
 * variable's or a helper function's name refers to it. What the parser and
 * the AST reader check of a class (that every instance variable is assigned
 * exactly once by its constructor, among other things) is `ClassChecks`'s.
 *
 * As a value, it is the pickle `core.flan.ast.Class@1 { name, doc?, final?,
 * vars?, construct?, methods?, funcs? }` (see the manual's page on Flan AST
 * types), whose `name` is a `symbol`; whose `final`, the `boolean` `true`, is
 * there only for a class declared `final`; whose `vars` is an `array` of
 * records `{ name, opt?, expr?, doc? }`; and whose lists are there only if
 * not empty. Make one with {@link Class.of}.
 */
export class Class extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name. */
  #name;

  /** @type {ReadonlyArray<ClassVar>} The instance variables. */
  #vars;

  /** @type {?FlanFunction} The constructor, or `null` for none. */
  #construct;

  /** @type {ReadonlyArray<FlanFunction>} The methods. */
  #methods;

  /** @type {ReadonlyArray<FlanFunction>} The helper functions. */
  #funcs;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /**
   * Constructs an instance. Use {@link Class.of} rather than calling this
   * directly.
   *
   * @param {string} name The name.
   * @param {ReadonlyArray<ClassVar>} vars The instance variables.
   * @param {?FlanFunction} construct The constructor, or `null` for none.
   * @param {ReadonlyArray<FlanFunction>} methods The methods, each named.
   * @param {ReadonlyArray<FlanFunction>} funcs The helper functions, each
   *   named.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [isFinal] Whether the class is declared `final`.
   * @param {?string} [doc] The doc comment's text, or `null` for none.
   */
  constructor(name, vars, construct, methods, funcs, span = null,
      isFinal = false, doc = null) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    } else if ((construct !== null)
        && ((construct?.kind !== 'function') || (construct.name !== null))) {
      throw FlanArgError.mustBe('construct', 'Function with no name, or null');
    } else if (!Class.#isNamedFunctions(methods)) {
      throw FlanArgError.mustBe('methods', 'Array<Function>, each named');
    } else if (!Class.#isNamedFunctions(funcs)) {
      throw FlanArgError.mustBe('funcs', 'Array<Function>, each named');
    } else if (typeof isFinal !== 'boolean') {
      throw FlanArgError.mustBe('isFinal', 'boolean');
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    }

    const theVars    = Class.#checkVars(vars);
    const theMethods = Object.freeze([...methods]);
    const theFuncs   = Object.freeze([...funcs]);
    const theSpan    = AstPayload.spanOf(span);
    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields     = [['name', AstPayload.symbol(name)]];

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (isFinal) {
      fields.push(['final', FabricBoolean.TRUE]);
    }

    if (theVars.length !== 0) {
      fields.push(['vars', AstPayload.array(theVars.map((v) => {
        const varFields = [];

        if (v.doc !== undefined) {
          varFields.push(['doc', AstPayload.string(v.doc)]);
        }

        if (v.expr !== undefined) {
          varFields.push(['expr', v.expr]);
        }

        varFields.push(['name', AstPayload.symbol(v.name)]);

        if (v.opt) {
          varFields.push(['opt', FabricBoolean.TRUE]);
        }

        return new FabricRecord(varFields);
      }))]);
    }

    if (construct !== null) {
      fields.push(['construct', construct]);
    }

    if (theMethods.length !== 0) {
      fields.push(['methods', AstPayload.array(theMethods)]);
    }

    if (theFuncs.length !== 0) {
      fields.push(['funcs', AstPayload.array(theFuncs)]);
    }

    super(Class.TAG, AstPayload.payload(fields, theSpan));

    this.#name      = name;
    this.#vars      = theVars;
    this.#construct = construct;
    this.#methods   = theMethods;
    this.#funcs     = theFuncs;
    this.#final     = isFinal;
    this.#doc       = doc;
    this.#span      = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {?FlanFunction} The constructor, or `null` for none. */
  get construct() {
    return this.#construct;
  }

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {ReadonlyArray<FlanFunction>} The helper functions. */
  get funcs() {
    return this.#funcs;
  }

  /** @returns {boolean} Whether the class is declared `final`. */
  get isFinal() {
    return this.#final;
  }

  /** @returns {'class'} The kind of node this is. */
  get kind() {
    return 'class';
  }

  /** @returns {ReadonlyArray<FlanFunction>} The methods. */
  get methods() {
    return this.#methods;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {ReadonlyArray<ClassVar>} The instance variables. */
  get vars() {
    return this.#vars;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a class statement. */
  static KEYWORD = 'class';

  /** @type {string} The word which begins a constructor. */
  static CONSTRUCTOR_WORD = 'constructor';

  /** @type {string} The word which marks a class `final`. */
  static FINAL_KEYWORD = 'final';

  /** @type {string} The word which begins a public method. */
  static PUBLIC_KEYWORD = 'public';

  /** @type {string} The name `this` is bound under. */
  static THIS_NAME = 'this';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Class');

  /**
   * Makes a class statement.
   *
   * @param {string} name The name.
   * @param {ReadonlyArray<ClassVar>} vars The instance variables.
   * @param {?FlanFunction} construct The constructor, or `null` for none.
   * @param {ReadonlyArray<FlanFunction>} methods The methods, each named.
   * @param {ReadonlyArray<FlanFunction>} funcs The helper functions, each
   *   named.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [isFinal] Whether the class is declared `final`.
   * @param {?string} [doc] The doc comment's text, or `null` for none.
   * @returns {Class} The node.
   */
  static of(name, vars, construct, methods, funcs, span = null,
      isFinal = false, doc = null) {
    return new Class(
      name, vars, construct, methods, funcs, span, isFinal, doc);
  }

  /**
   * Checks the instance variables, and gives them frozen.
   *
   * @param {*} vars The instance variables.
   * @returns {ReadonlyArray<ClassVar>} The same, checked and frozen.
   */
  static #checkVars(vars) {
    const what = 'array of `{ name: string, opt?: boolean, '
      + 'expr?: expression, doc?: string }`, no name twice';

    if (!Array.isArray(vars)) {
      throw FlanArgError.mustBe('vars', what);
    }

    const names = new Set();

    return Object.freeze(vars.map((v) => {
      const { name, opt, expr, doc } = v ?? {};

      if ((typeof name !== 'string') || names.has(name)
          || ((opt !== undefined) && (typeof opt !== 'boolean'))
          || ((expr !== undefined) && !AstPayload.isExpression(expr))
          || ((doc !== undefined) && (typeof doc !== 'string'))) {
        throw FlanArgError.mustBe('vars', what);
      }

      names.add(name);

      /** @type {ClassVar} */
      const checked = { name };

      if (opt) {
        checked.opt = true;
      }

      if (expr !== undefined) {
        checked.expr = expr;
      }

      if (doc !== undefined) {
        checked.doc = doc;
      }

      return Object.freeze(checked);
    }));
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
