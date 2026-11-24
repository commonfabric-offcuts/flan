import { FabrivalRuntimeError } from '@this/error';
import { Variable } from '@this/flan-ast';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Variable`: what evaluating a variable reference
 * does, which is to produce the value its name is bound to in the
 * environment. One of the internal objects that `Translator` makes from a
 * parsed expression.
 */
export class VariableExec {
  /** @type {string} The name. */
  #name;

  /**
   * Constructs an instance.
   *
   * @param {Variable} variable The variable reference.
   */
  constructor(variable) {
    this.#name = variable.name;
    Object.freeze(this);
  }

  /**
   * Evaluates the reference: the value its name is bound to.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalRuntimeError} Thrown if the name is not bound.
   */
  evaluate(env) {
    const result = env.lookupElseNull(this.#name);

    if (result === null) {
      throw FabrivalRuntimeError.unboundVariable(
        Variable.referenceTextOf(this.#name));
    }

    return result;
  }

  /**
   * Evaluates the reference, as {@link #evaluate} does: a reference always
   * produces a value, or fails.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   */
  evaluateElseNull(env) {
    return this.evaluate(env);
  }

  static {
    Object.freeze(this);
  }
}
