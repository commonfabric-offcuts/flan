import { FabrivalRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * The executable form of a `VarRef`: what evaluating a variable reference
 * does, which is to produce the value its name is bound to in the
 * environment. One of the internal objects that `Translator` makes from a
 * parsed expression.
 */
export class VarRefExec {
  /** @type {string} The name. */
  #name;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {VarRef} variable The variable reference.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(variable, span) {
    this.#name = variable.name;
    this.#span = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this reference carries, or
   * `null` if it has none.
   */
  get span() {
    return this.#span;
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
      throw FabrivalRuntimeError.withSpan(
        FabrivalRuntimeError.unboundVariable(
          VarRef.referenceTextOf(this.#name)),
        this.#span);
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
