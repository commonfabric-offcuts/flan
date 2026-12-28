import { FabricBoolean, FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/Call').FlanStatement} FlanStatement */
/** @typedef {import('#x/Function').Function} FlanFunction */

/** @typedef {import('#x/Class').Class} Class */
/** @typedef {import('#x/VarDef').VarDef} VarDef */

/**
 * A block, per the manual's page on blocks: an expression made of definitions
 * and statements, evaluated in a scope of its own, and optionally a result, the
 * expression of a final `=>` statement. The block produces its result's value,
 * or `void` if it has no result (or its result produces none); the statements'
 * own values are not used. Make one directly with {@link Block.of}.
 *
 * A block's bindings are stated up front, in sections evaluated before its
 * statements: first `vars`, its `VarDef`s (`const` and `let` declarations),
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
 * under the block's `breakerName` for its definitions, statements, and
 * result, and the block produces at once whatever a call of the breaker's
 * `break` gives it, if one is made while the block is being evaluated. The
 * syntax `block <name> { ... }` makes such a block, binding the breaker under
 * the name `break <name>` (which the forms `break <name> => ...` and `breaker
 * <name>` refer to); the node itself binds whatever name it holds.
 *
 * A result written `=> ?<operand>` may produce `void` (`resultOpt`); any other
 * must produce a value, and is a runtime error where it produces `void`. What
 * the block's breaker is given is not its result, and need not be a value.
 *
 * As a value, it is the pickle
 * `core.flan.ast.Block@1 { breakerName, vars, funcs, statements, result,
 * resultOpt }`, `breakerName` and `result` only if there are such,
 * `resultOpt` (`true`) only if so, and `vars` and `funcs` only if not empty
 * (see the manual's page on Flan AST types); `breakerName` is a `symbol`,
 * which the getter {@link #breakerName} gives as a string. (A program's
 * imports are its `Program` node's, around its body.)
 */
export class Block extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The name the breaker is bound to, or `null` for none. */
  #breakerName;

  /** @type {ReadonlyArray<VarDef>} The variable definitions, in order. */
  #vars;

  /** @type {ReadonlyArray<FlanFunction|Class>} The functions, in order. */
  #funcs;

  /**
   * @type {ReadonlyArray<FlanStatement>} The statements, in order.
   */
  #statements;

  /** @type {?FlanExpression} The result, or `null` for none. */
  #result;

  /** @type {boolean} Whether the result may produce `void`. */
  #resultOpt;

  /**
   * Constructs an instance. Use {@link Block.of} (or `FlanParser`) rather
   * than calling this directly.
   *
   * @param {Array<FlanStatement>} statements The statements, in order,
   *   possibly none: expressions and assignments.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [breakerName] The name the block's breaker is bound
   *   to, or `null` (the default) for a block with no breaker.
   * @param {Array<VarDef>} [vars] The variable definitions, in order,
   *   possibly none (the default).
   * @param {ReadonlyArray<FlanFunction|Class>} [funcs] The functions, each
   *   with a name, and classes, in order, possibly none (the default). No
   *   name may be both a variable's and a function's, nor any one's twice.
   * @param {boolean} [resultOpt] Whether the result may produce `void`, as
   *   a result written `=> ?<operand>` may; `false` (the default) for a
   *   result which must produce a value. Only a block with a result may
   *   have it.
   */
  constructor(statements, result = null, span = null, breakerName = null,
      vars = [], funcs = [], resultOpt = false) {
    if (!Array.isArray(statements)
        || !statements.every((s) => AstPayload.isStatement(s))) {
      throw FlanArgError.mustBe('statements', Block.#STATEMENTS);
    } else if (!Array.isArray(vars)
        || !vars.every((v) => v?.kind === 'varDef')) {
      throw FlanArgError.mustBe('vars', 'Array<VarDef>');
    } else if (!Array.isArray(funcs)
        || !funcs.every((f) => (((f?.kind === 'function')
          || (f?.kind === 'class')) && (f.name !== null)))) {
      throw FlanArgError.mustBe('funcs', 'Array<Function|Class>, each named');
    } else if ((result !== null) && !AstPayload.isExpression(result)) {
      throw FlanArgError.mustBe('result', Block.#RESULT);
    } else if ((breakerName !== null) && (typeof breakerName !== 'string')) {
      throw FlanArgError.mustBe('breakerName', 'string|null');
    } else if ((typeof resultOpt !== 'boolean')
        || (resultOpt && (result === null))) {
      throw FlanArgError.mustBe('resultOpt', 'boolean, `false` with no result');
    }

    const declared = new Set();
    const names    = [
      ...vars.map((v) => v.name),
      ...funcs.map((f) => f.name)
    ];

    for (const name of names) {
      if (declared.has(name)) {
        throw FlanArgError.mustBe(
          'vars and funcs', 'without two definitions of one name');
      }
      declared.add(name);
    }

    const theVars       = Object.freeze([...vars]);
    const theFuncs      = Object.freeze([...funcs]);
    const theStatements = Object.freeze([...statements]);
    const theSpan       = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [];

    if (breakerName !== null) {
      fields.push(['breakerName', AstPayload.symbol(breakerName)]);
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

    if (resultOpt) {
      fields.push(['resultOpt', FabricBoolean.TRUE]);
    }

    super(Block.TAG, AstPayload.payload(fields, theSpan));

    this.#vars        = theVars;
    this.#funcs       = theFuncs;
    this.#statements  = theStatements;
    this.#result      = result;
    this.#resultOpt   = resultOpt;
    this.#span        = theSpan;
    this.#breakerName = breakerName;
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name the breaker is bound to, or `null` for a
   * block with no breaker.
   */
  get breakerName() {
    return this.#breakerName;
  }

  /**
   * @returns {ReadonlyArray<FlanFunction|Class>} The functions, each with
   * a name, and classes, in order.
   */
  get funcs() {
    return this.#funcs;
  }

  /** @returns {'block'} The kind of node this is. */
  get kind() {
    return 'block';
  }

  /** @returns {?FlanExpression} The result, or `null` for none. */
  get result() {
    return this.#result;
  }

  /**
   * @returns {boolean} Whether the result may produce `void`, as a result
   * written `=> ?<operand>` may. A result which may not is a runtime error
   * where it produces `void` (where the block would produce none).
   */
  get resultOpt() {
    return this.#resultOpt;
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
   * `block` (or `break`, or `breaker`): `break <name>`, which is not an
   * identifier, so the plain name is not bound. The loop and function forms
   * bind theirs the same way: `break break`, `break continue`, and
   * `break return`.
   *
   * @param {string} name The name as written.
   * @returns {string} The bound name.
   */
  static breakerNameOf(name) {
    return `${Block.BREAK_KEYWORD} ${name}`;
  }

  /**
   * Makes a pickle.
   *
   * @param {Array<FlanStatement>} statements The statements, in order,
   *   possibly none: expressions and assignments.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [breakerName] The name the block's breaker is bound
   *   to, or `null` (the default) for a block with no breaker.
   * @param {Array<VarDef>} [vars] The variable definitions, in order,
   *   possibly none (the default).
   * @param {ReadonlyArray<FlanFunction|Class>} [funcs] The functions, each
   *   with a name, and classes, in order, possibly none (the default).
   * @param {boolean} [resultOpt] Whether the result may produce `void`
   *   (default `false`).
   * @returns {Block} The instance.
   */
  static of(statements, result = null, span = null, breakerName = null,
      vars = [], funcs = [], resultOpt = false) {
    return new Block(statements, result, span, breakerName, vars, funcs,
      resultOpt);
  }

  static {
    Object.freeze(this);
  }
}
