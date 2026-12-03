import { FabrivalRuntimeError } from '@this/error';

import { FunctionDefsExec } from '#p/FunctionDefsExec';
import { VarDefExec } from '#p/VarDefExec';
import { VarSetExec } from '#p/VarSetExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').StatementExec} StatementExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Block`: what evaluating a block does, which is to
 * evaluate its statements in order in a scope of its own, each declaration
 * (and each run of function definitions) binding its names for what follows
 * it in the block, each assignment giving its variable a value, discarding
 * the statements' values, and then to produce its result's value, or `void`
 * if it has no result. One of the internal
 * objects that `Translator` makes from a parsed expression.
 */
export class BlockExec {
  /**
   * @type {ReadonlyArray<StatementExec>} The statements, translated, in
   * order.
   */
  #statements;

  /** @type {?ExpressionExec} The result, translated, or `null` for none. */
  #result;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<StatementExec>} statements The block's statements,
   *   translated, in order.
   * @param {?ExpressionExec} result The block's result, translated, or
   *   `null` for none.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(statements, result, span) {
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
   * Evaluates the statements in order, starting in the given environment,
   * and then the result, in the environment as the statements leave it. A
   * statement which fails throws its runtime error, and nothing after it is
   * evaluated; the error carries the block's span if nothing nearer the
   * problem had one to give it.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result's value, or `null` if there is no
   *   result or it produces `void`.
   * @throws {FabrivalRuntimeError} Thrown if a statement or the result
   *   fails.
   */
  evaluateElseNull(env) {
    let current = env;

    try {
      for (const statement of this.#statements) {
        if ((statement instanceof VarDefExec)
            || (statement instanceof FunctionDefsExec)) {
          current = statement.bind(current);
        } else if (statement instanceof VarSetExec) {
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

  static {
    Object.freeze(this);
  }
}
