import { FabrivalArgumentError } from '@this/error';
import { FlanAst } from '@this/flan-ast';

import { Evaluation } from '#p/Evaluation';
import { Translator } from '#p/Translator';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('@this/error').FabrivalRuntimeError} FabrivalRuntimeError
 */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('@this/flan-ast').Apply} Apply */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Escape} Escape */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */

/**
 * A parsed expression made ready for evaluation, in any number of
 * environments: what `FlanRuntime.prepareExpression()` returns. Evaluating it
 * does what the manual's Flan page says of the expression; an expression may
 * produce no value, which {@link #evaluateElseNull} accepts and
 * {@link #evaluate} does not.
 */
export class PreparedExpression {
  /** @type {ExpressionExec} The expression, translated. */
  #exec;

  /**
   * Constructs an instance. Use `FlanRuntime.prepareExpression()` rather than
   * calling this directly.
   *
   * @param {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Escape
   *   |Loop|FlanFunction}
   *   expression The expression, an expression node.
   */
  constructor(expression) {
    if (!FlanAst.isExpression(expression)) {
      throw FabrivalArgumentError.mustBe(
        'expression',
        'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Escape|Loop'
        + '|Function');
    }

    this.#exec = Translator.translateExpression(expression);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the expression in the given environment, for its value: an
   * expression which produces no value is a runtime error here.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the expression.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or
   *   produces no value.
   */
  evaluate(env) {
    return Evaluation.valueOf(
      this.#exec, PreparedExpression.#checkEnv(env), 'a result');
  }

  /**
   * Evaluates the expression in the given environment, accepting that it may
   * produce no value, as the top level of a program does.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the expression.
   * @returns {?BaseFabricValue} The result, or `null` if the expression
   *   produces no value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails.
   */
  evaluateElseNull(env) {
    return this.#exec.evaluateElseNull(PreparedExpression.#checkEnv(env));
  }

  //
  // Static members
  //

  /**
   * Checks that an argument is an environment.
   *
   * @param {Environment} env The argument.
   * @returns {Environment} `env`.
   */
  static #checkEnv(env) {
    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    return env;
  }

  static {
    Object.freeze(this);
  }
}
