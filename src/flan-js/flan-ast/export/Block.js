import { FabricInstance } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/Call').FlanStatement} FlanStatement */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/Import').Import} Import */
/** @typedef {import('#x/VarDef').VarDef} VarDef */

/**
 * A block, per the manual's Flan page: an expression made of definitions and
 * statements, evaluated in a scope of its own, and optionally a result, the
 * expression of a final `=>` statement. The block produces its result's value,
 * or `void` if it has no result (or its result produces none); the
 * statements' own values are not used. Make one directly with {@link
 * Block.of}.
 *
 * A block's bindings are stated up front, in sections evaluated before its
 * statements: first `imports`, its `Import`s, which only the block of a
 * program's top has (and which a parse gives only it), binding each name to
 * a source's binding, as a `const` would; then `vars`, its `VarDef`s (`const`
 * and `let` declarations),
 * evaluated in order, each seeing only those before it; then `funcs`, its
 * named `Function`s, made all together (`letrec`), each seeing all of the
 * block's `vars` and `funcs`, itself included. Then the statements (each an
 * expression or an assignment) are evaluated in order, and then the result,
 * all with every one of the block's names bound. A block binds a name at most
 * once, and its names hide bindings of the same names outside it. Text whose
 * definitions come after a statement, or whose `const` or `let` comes after a
 * `fn`, is parsed as blocks nested in one another, each inner one the result
 * of the one around it (see the manual's page on Flan AST types).
 *
 * A block may also have a breaker: then evaluating it makes a new breaker
 * (an object whose method `break` ends the block's evaluation early), bound
 * under the block's `breaker` name for its definitions, statements, and
 * result, and the block produces at once whatever a call of the breaker's
 * `break` gives it, if one is made while the block is being evaluated. The
 * syntax `block <name> { ... }` makes such a block, binding the breaker under
 * the name `break <name>` (which the forms `break <name> => ...` and `breaker
 * <name>` refer to); the node itself binds whatever name it holds.
 *
 * As a value, it is the instance
 * `core.flan.ast.Block@1 { breaker, imports, vars, funcs, statements,
 * result }`, `breaker` and `result` only if there are such and `imports`,
 * `vars`, and `funcs` only if not empty (see the manual's page on Flan AST
 * types); `breaker` is a `symbol`, which the getter {@link #breaker} gives
 * as a string.
 */
export class Block extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The name the breaker is bound to, or `null` for none. */
  #breaker;

  /** @type {ReadonlyArray<Import>} The imports, in order. */
  #imports;

  /** @type {ReadonlyArray<VarDef>} The variable definitions, in order. */
  #vars;

  /** @type {ReadonlyArray<FlanFunction>} The functions, in order. */
  #funcs;

  /**
   * @type {ReadonlyArray<FlanStatement>} The statements, in order.
   */
  #statements;

  /** @type {?FlanExpression} The result, or `null` for none. */
  #result;

  /**
   * Constructs an instance. Use {@link Block.of} (or `FlanParser`) rather
   * than calling this directly.
   *
   * @param {Array<FlanStatement>} statements The statements, in order,
   *   possibly none: expressions and assignments.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [breaker] The name the block's breaker is bound to, or
   *   `null` (the default) for a block with no breaker.
   * @param {Array<VarDef>} [vars] The variable definitions, in order,
   *   possibly none (the default).
   * @param {Array<FlanFunction>} [funcs] The functions, in order, each with
   *   a name, possibly none (the default). No name may be both a variable's
   *   and a function's, nor any one's twice.
   * @param {Array<Import>} [imports] The imports, in order, possibly none
   *   (the default). No name an import binds may be bound by another import,
   *   a variable, or a function.
   */
  constructor(statements, result = null, span = null, breaker = null,
      vars = [], funcs = [], imports = []) {
    if (!Array.isArray(statements)
        || !statements.every((s) => AstPayload.isStatement(s))) {
      throw FlanArgError.mustBe('statements', Block.#STATEMENTS);
    } else if (!Array.isArray(vars)
        || !vars.every((v) => v?.kind === 'varDef')) {
      throw FlanArgError.mustBe('vars', 'Array<VarDef>');
    } else if (!Array.isArray(funcs)
        || !funcs.every((f) => (f?.kind === 'function') && (f.name !== null))) {
      throw FlanArgError.mustBe('funcs', 'Array<Function>, each named');
    } else if (!Array.isArray(imports)
        || !imports.every((i) => i?.kind === 'import')) {
      throw FlanArgError.mustBe('imports', 'Array<Import>');
    } else if ((result !== null) && !AstPayload.isExpression(result)) {
      throw FlanArgError.mustBe('result', Block.#RESULT);
    } else if ((breaker !== null) && (typeof breaker !== 'string')) {
      throw FlanArgError.mustBe('breaker', 'string|null');
    }

    const declared = new Set();
    const names    = [
      ...imports.flatMap((i) => i.bindings.map((b) => b.name)),
      ...vars.map((v) => v.name),
      ...funcs.map((f) => f.name)
    ];

    for (const name of names) {
      if (declared.has(name)) {
        throw FlanArgError.mustBe(
          'imports, vars, and funcs', 'without two definitions of one name');
      }
      declared.add(name);
    }

    const theImports    = Object.freeze([...imports]);
    const theVars       = Object.freeze([...vars]);
    const theFuncs      = Object.freeze([...funcs]);
    const theStatements = Object.freeze([...statements]);
    const theSpan       = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [];

    if (breaker !== null) {
      fields.push(['breaker', AstPayload.symbol(breaker)]);
    }

    if (theImports.length !== 0) {
      fields.push(['imports', AstPayload.array(theImports)]);
    }

    if (theVars.length !== 0) {
      fields.push(['vars', AstPayload.array(theVars)]);
    }

    if (theFuncs.length !== 0) {
      fields.push(['funcs', AstPayload.array(theFuncs)]);
    }

    fields.push(['statements', AstPayload.array(theStatements)]);

    if (result !== null) {
      fields.push(['result', result]);
    }

    super(Block.TAG, AstPayload.payload(fields, theSpan));

    this.#imports    = theImports;
    this.#vars       = theVars;
    this.#funcs      = theFuncs;
    this.#statements = theStatements;
    this.#result     = result;
    this.#span       = theSpan;
    this.#breaker    = breaker;
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name the breaker is bound to, or `null` for a
   * block with no breaker.
   */
  get breaker() {
    return this.#breaker;
  }

  /**
   * @returns {ReadonlyArray<FlanFunction>} The functions, in order, each
   * with a name.
   */
  get funcs() {
    return this.#funcs;
  }

  /** @returns {ReadonlyArray<Import>} The imports, in order. */
  get imports() {
    return this.#imports;
  }

  /** @returns {'block'} The kind of node this is. */
  get kind() {
    return 'block';
  }

  /** @returns {?FlanExpression} The result, or `null` for none. */
  get result() {
    return this.#result;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * @returns {ReadonlyArray<FlanStatement>} The statements, in
   * order.
   */
  get statements() {
    return this.#statements;
  }

  /** @returns {ReadonlyArray<VarDef>} The variable definitions, in order. */
  get vars() {
    return this.#vars;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word which begins a block with a breaker: `block
   * <name> {...}`.
   */
  static KEYWORD = 'block';

  /**
   * @type {string} The word which begins the names the syntax binds breakers
   * to (see {@link #breakerNameOf}), as it begins the forms which use them.
   */
  static BREAK_KEYWORD = 'break';

  /** @type {string} The name of a breaker's one method. */
  static BREAK_METHOD = 'break';

  /** @type {string} The word which begins `breaker <name>`. */
  static BREAKER_KEYWORD = 'breaker';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Block');

  /** @type {string} What the result must be, for argument errors. */
  static #RESULT = AstPayload.EXPRESSION_TYPES;

  /** @type {string} What the statements must be, for argument errors. */
  static #STATEMENTS = `Array<${AstPayload.STATEMENT_TYPES}>`;

  /**
   * Gets the name the syntax binds a breaker to, for the name written after
   * `block` (or `break`, or `breaker`): `break <name>`, which is no
   * identifier, so the plain name is not bound. The loop and function forms
   * bind theirs the same way: `break break`, `break continue`, and `break
   * return`.
   *
   * @param {string} name The name as written.
   * @returns {string} The bound name.
   */
  static breakerNameOf(name) {
    return `${Block.BREAK_KEYWORD} ${name}`;
  }

  /**
   * Makes an instance.
   *
   * @param {Array<FlanStatement>} statements The statements, in order,
   *   possibly none: expressions and assignments.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [breaker] The name the block's breaker is bound to, or
   *   `null` (the default) for a block with no breaker.
   * @param {Array<VarDef>} [vars] The variable definitions, in order,
   *   possibly none (the default).
   * @param {Array<FlanFunction>} [funcs] The functions, in order, each with
   *   a name, possibly none (the default).
   * @param {Array<Import>} [imports] The imports, in order, possibly none
   *   (the default).
   * @returns {Block} The instance.
   */
  static of(statements, result = null, span = null, breaker = null,
      vars = [], funcs = [], imports = []) {
    return new Block(statements, result, span, breaker, vars, funcs, imports);
  }

  static {
    Object.freeze(this);
  }
}
