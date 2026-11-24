import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `VoidWrangler`: what evaluating a `void` wrangler
 * does, which is to produce what the first of its expressions to produce a
 * value produces, evaluating them left to right and none after that one. One
 * of the internal objects that `Translator` makes from a parsed expression.
 */
export class VoidWranglerExec {
  /** @type {ReadonlyArray<ExpressionExec>} The expressions, two or more. */
  #operands;

  /**
   * Constructs an instance.
   *
   * @param {Array<ExpressionExec>} operands The wrangler's expressions,
   *   translated.
   */
  constructor(operands) {
    this.#operands = Object.freeze([...operands]);
    Object.freeze(this);
  }

  /**
   * Evaluates the expressions in the given environment, left to right, up to
   * the first which produces a value, which is the result. An error in any
   * of them is that expression's own.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result, or `null` if no expression
   *   produces a value.
   * @throws {FabrivalRuntimeError} Thrown if an expression which is evaluated
   *   fails.
   */
  evaluateElseNull(env) {
    const operands = this.#operands;
    let   result   = operands[0].evaluateElseNull(env);

    for (let i = 1; (result === null) && (i < operands.length); i++) {
      result = operands[i].evaluateElseNull(env);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
