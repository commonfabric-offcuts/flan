import { FlanRuntimeError } from '@this/error';

import { BreakSignal } from '#p/BreakSignal';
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
 *
 * A statement whose value may be a breaking value (see `BreakSignal`) is
 * checked: a breaking value ends the block at once, as what it produces.
 * Other statements are not.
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

  /**
   * @type {?ReadonlyArray<boolean>} For each statement, whether its value
   * may be a breaking value; or `null` if none's may.
   */
  #checks;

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
   * @param {?ReadonlyArray<boolean>} [checks] For each statement, whether its
   *   value may be a breaking value; or `null` if none's may.
   */
  constructor(vars, funcs, statements, result, span, checks = null) {
    this.#vars       = Object.freeze([...vars]);
    this.#funcs      = funcs;
    this.#hasDefs    = (vars.length !== 0) || (funcs !== null);
    this.#statements = Object.freeze([...statements]);
    this.#result     = result;
    this.#span       = span;
    this.#checks     = (checks === null) ? null : Object.freeze([...checks]);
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
   *   result or it produces `void`; or a breaking value which a statement
   *   gave.
   * @throws {FlanRuntimeError} Thrown if a definition, statement, or the
   *   result fails.
   */
  evaluateElseNull(env) {
    try {
      // The definitions are bound by a method of their own, whose frame is
      // gone by the time the statements and result run: see the manual's
      // limit on recursion depth.
      const current = this.#hasDefs ? this.#bindDefs(env) : env;

      if (this.#checks === null) {
        for (const statement of this.#statements) {
          if (statement instanceof VarSetExec) {
            statement.execute(current);
          } else {
            statement.evaluateElseNull(current);
          }
        }
      } else {
        const signal = this.#statementsChecking(current);

        if (signal !== null) {
          return /** @type {*} */ (signal);
        }
      }

      return (this.#result === null)
        ? null
        : this.#result.evaluateElseNull(current);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Evaluates the statements, checking those whose value may be a breaking
   * value: one which is ends them.
   *
   * @param {Environment} env The environment the statements are evaluated
   *   in.
   * @returns {?BreakSignal} The breaking value a statement gave, or `null`
   *   if none did.
   */
  #statementsChecking(env) {
    const statements = this.#statements;
    const checks     = /** @type {ReadonlyArray<boolean>} */ (this.#checks);

    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i];

      if (statement instanceof VarSetExec) {
        statement.execute(env);
      } else {
        const value = statement.evaluateElseNull(env);

        if (checks[i] && (value instanceof BreakSignal)) {
          return value;
        }
      }
    }

    return null;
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
