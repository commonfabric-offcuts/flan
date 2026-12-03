import { PreparedExpression } from '#x/PreparedExpression';
import { PreparedStatementSequence } from '#x/PreparedStatementSequence';

/** @typedef {import('@this/flan-ast').Apply} Apply */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').StatementSequence} StatementSequence */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */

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
   * @param {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If
   *   |Loop|FlanFunction|IsVoid}
   *   expression The expression, an expression node, as
   *   `FlanParser.parseExpression()` gives it.
   * @returns {PreparedExpression} The expression, ready to evaluate.
   */
  static prepareExpression(expression) {
    return new PreparedExpression(expression);
  }

  /**
   * Prepares a parsed statement sequence for evaluation.
   *
   * @param {StatementSequence} program The program, as
   *   `FlanParser.parseStatementSequence()` gives it.
   * @returns {PreparedStatementSequence} The program, ready to evaluate.
   */
  static prepareStatementSequence(program) {
    return new PreparedStatementSequence(program);
  }

  static {
    Object.freeze(this);
  }
}
