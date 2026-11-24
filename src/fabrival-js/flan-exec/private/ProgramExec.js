import { FabrivalRuntimeError } from '@this/error';

import { DeclarationExec } from '#p/DeclarationExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {{ path: string, start: number, length: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * The executable form of a `Program`: what evaluating a statement list does,
 * which is to evaluate its statements in order in one scope, each `const`
 * binding its name for the statements after it. One of the internal objects
 * that `Translator` makes from a parsed program.
 */
export class ProgramExec {
  /**
   * @type {ReadonlyArray<ExpressionExec|DeclarationExec>} The statements,
   * translated, in order.
   */
  #statements;

  /** @type {?FlanSpan} The program's span, or `null` if it has none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<ExpressionExec|DeclarationExec>} statements The program's
   *   statements, translated, in order.
   * @param {?FlanSpan} span The program's span, or `null` if it has none.
   */
  constructor(statements, span) {
    this.#statements = Object.freeze([...statements]);
    this.#span       = span;
    Object.freeze(this);
  }

  /**
   * Evaluates the statements in order, starting in the given environment,
   * and yields the result of each expression as it is produced: its value,
   * or `null` if it produces none. A declaration yields nothing: its
   * expression is evaluated, and the statements after it are evaluated in an
   * environment with its name bound to the value. A statement is evaluated
   * when its turn comes and not before, so what a statement does (printing,
   * say) happens between the results on either side of it.
   * A statement which fails throws its runtime error from the iteration,
   * and the statements after it are not evaluated; the error carries the
   * program's span if nothing nearer the problem had one to give it.
   *
   * @param {Environment} env The environment.
   * @yields {?BaseFabricValue} Each expression's result, or `null` for one
   *   which produces no value.
   */
  *results(env) {
    let current = env;

    for (const statement of this.#statements) {
      let result;

      try {
        if (statement instanceof DeclarationExec) {
          current = current.with(statement.name, statement.evaluate(current));
          continue;
        }

        result = statement.evaluateElseNull(current);
      } catch (e) {
        throw FabrivalRuntimeError.withSpan(e, this.#span);
      }

      yield result;
    }
  }

  static {
    Object.freeze(this);
  }
}
