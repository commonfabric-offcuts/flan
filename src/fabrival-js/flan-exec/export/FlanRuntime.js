import { PreparedExpression } from '#x/PreparedExpression';
import { PreparedProgram } from '#x/PreparedProgram';

/** @typedef {import('@this/flan-ast').Expression} Expression */
/** @typedef {import('@this/flan-ast').Program} Program */

/**
 * The entry point of the language runtime: it makes a parsed program or
 * expression (which is data, and does nothing) ready for evaluation. Preparing
 * one translates it, once, into internal objects which evaluate it; the
 * result evaluates it in any number of environments.
 */
export class FlanRuntime {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Prepares a parsed expression for evaluation.
   *
   * @param {Expression} expression The expression, as
   *   `FlanParser.parseExpression()` gives it.
   * @returns {PreparedExpression} The expression, ready to evaluate.
   */
  static prepareExpression(expression) {
    return new PreparedExpression(expression);
  }

  /**
   * Prepares a parsed statement list for evaluation.
   *
   * @param {Program} program The program, as `FlanParser.parseProgram()`
   *   gives it.
   * @returns {PreparedProgram} The program, ready to evaluate.
   */
  static prepareProgram(program) {
    return new PreparedProgram(program);
  }

  static {
    Object.freeze(this);
  }
}
