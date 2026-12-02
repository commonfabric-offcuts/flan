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
 * environment, or no value for a name bound to none. One of the internal
 * objects that `Translator` makes from a parsed expression.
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
   * Evaluates the reference: the value its name is bound to, or `null` if
   * it is bound to no value (as an omitted optional parameter is).
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The value, or `null` for no value.
   * @throws {FabrivalRuntimeError} Thrown if the name is not bound.
   */
  evaluateElseNull(env) {
    const result = env.lookupElseNull(this.#name);

    if ((result === null) && !env.has(this.#name)) {
      throw FabrivalRuntimeError.withSpan(
        FabrivalRuntimeError.unboundVariable(
          VarRef.referenceTextOf(this.#name)),
        this.#span);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
