import { FabrivalArgumentError } from '@this/error';

import { Translator } from '#p/Translator';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('@this/error').FabrivalRuntimeError} FabrivalRuntimeError
 */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('@this/flan-ast').Expression} Expression */

/**
 * A parsed expression made ready for evaluation, in any number of
 * environments: what `FlanRuntime.prepareExpression()` returns. Evaluating
 * it, per the manual's Flan page, evaluates the expression's `primary` and
 * applies what follows it, each a call of a method of the value before it;
 * an expression may produce no value, which {@link #evaluateElseNull}
 * accepts and {@link #evaluate} does not.
 */
export class PreparedExpression {
  /** @type {ExpressionExec} The expression, translated. */
  #exec;

  /**
   * Constructs an instance. Use `FlanRuntime.prepareExpression()` rather than
   * calling this directly.
   *
   * @param {Expression} expression The expression.
   */
  constructor(expression) {
    if (expression?.kind !== 'expression') {
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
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
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound, anything
   *   which follows the `primary` cannot be applied, or the expression
   *   produces no value.
   */
  evaluate(env) {
    return this.#exec.evaluate(PreparedExpression.#checkEnv(env));
  }

  /**
   * Evaluates the expression in the given environment, accepting that it may
   * produce no value, as the top level of a program does.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the expression.
   * @returns {?BaseFabricValue} The result, or `null` if the expression
   *   produces no value.
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound or
   *   anything which follows the `primary` cannot be applied.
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
