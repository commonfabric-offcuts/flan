import { FabrivalRuntimeError } from '@this/error';

import { VarSetExec } from '#p/VarSetExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/FuncsExec').FuncsExec} FuncsExec */
/** @typedef {import('#p/VarDefExec').VarDefExec} VarDefExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {ExpressionExec|VarSetExec} BlockStatementExec A block's
 * statement, translated: an expression or an assignment.
 */

/**
 * The executable form of a `Block`: what evaluating a block does, which is,
 * in a scope of its own, to evaluate its variable definitions in order, each
 * binding its name for what follows; then to make its functions, all bound
 * together (`letrec`); then to evaluate its statements in order, each
 * assignment giving its variable a value and the others' values discarded;
 * and then to produce its result's value, or `void` if it has no result. One
 * of the internal objects that `Translator` makes from a parsed expression.
 */
export class BlockExec {
  /** @type {ReadonlyArray<VarDefExec>} The variable definitions, in order. */
  #vars;

  /** @type {?FuncsExec} The functions, or `null` if there are none. */
  #funcs;

  /** @type {boolean} Whether there are any variables or functions. */
  #hasDefs;

  /**
   * @type {ReadonlyArray<BlockStatementExec>} The statements, translated,
   * in order.
   */
  #statements;

  /** @type {?ExpressionExec} The result, translated, or `null` for none. */
  #result;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<VarDefExec>} vars The block's variable definitions,
   *   translated, in order.
   * @param {?FuncsExec} funcs The block's functions, translated, or `null`
   *   if it has none.
   * @param {Array<BlockStatementExec>} statements The block's statements,
   *   translated, in order.
   * @param {?ExpressionExec} result The block's result, translated, or
   *   `null` for none.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(vars, funcs, statements, result, span) {
    this.#vars       = Object.freeze([...vars]);
    this.#funcs      = funcs;
    this.#hasDefs    = (vars.length !== 0) || (funcs !== null);
    this.#statements = Object.freeze([...statements]);
    this.#result     = result;
    this.#span       = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this block carries (that it
   * produces `void` where one is required), or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the variable definitions, functions, and statements in order,
   * starting in the given environment, and then the result, in the
   * environment as they leave it. One which fails throws its runtime error,
   * and nothing after it is evaluated; the error carries the block's span if
   * nothing nearer the problem had one to give it.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result's value, or `null` if there is no
   *   result or it produces `void`.
   * @throws {FabrivalRuntimeError} Thrown if a definition, statement, or the
   *   result fails.
   */
  evaluateElseNull(env) {
    try {
      // The definitions are bound by a method of their own, whose frame is
      // gone by the time the statements and result run: see the manual's
      // limit on recursion depth.
      const current = this.#hasDefs ? this.#bindDefs(env) : env;

      for (const statement of this.#statements) {
        if (statement instanceof VarSetExec) {
          statement.execute(current);
        } else {
          statement.evaluateElseNull(current);
        }
      }

      return (this.#result === null)
        ? null
        : this.#result.evaluateElseNull(current);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Binds the variable definitions, in order, and then the functions.
   *
   * @param {Environment} env The environment the block is evaluated in.
   * @returns {Environment} The environment with the block's names bound.
   */
  #bindDefs(env) {
    let current = env;

    for (const v of this.#vars) {
      current = v.bind(current);
    }

    return (this.#funcs === null) ? current : this.#funcs.bind(current);
  }

  static {
    Object.freeze(this);
  }
}
