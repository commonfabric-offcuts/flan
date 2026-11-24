import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/VoidWrangler').VoidWrangler} VoidWrangler */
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
   * @type {ReadonlyArray<string>} The source text of each alternative: of
   * each of {@link #operands} but the first, in order.
   */
  #texts;

  /**
   * Constructs an instance.
   *
   * @param {VoidWrangler} wrangler The `void` wrangler.
   * @param {Array<ExpressionExec>} operands The wrangler's expressions,
   *   translated.
   */
  constructor(wrangler, operands) {
    this.#operands = Object.freeze([...operands]);
    this.#texts    = wrangler.texts;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the expressions in the given environment, left to right, up to
   * the first which produces a value, which is the result. An error in the
   * first expression is that expression's own; one in an alternative is
   * wrapped in an error that names the alternative.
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
      try {
        result = operands[i].evaluateElseNull(env);
      } catch (e) {
        if (e instanceof FabrivalRuntimeError) {
          throw FabrivalRuntimeError.inPart(
            VoidWranglerExec.ALTERNATIVE_NAME, this.#texts[i - 1], e);
        }
        throw e;
      }
    }

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {string} What an alternative is called in an error which names
   * one.
   */
  static ALTERNATIVE_NAME = '`??` alternative';

  static {
    Object.freeze(this);
  }
}
