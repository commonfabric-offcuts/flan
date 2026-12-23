import { FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a `VoidWrangler`: what evaluating a `void` wrangler
 * does, which is to produce what the first of its expressions to produce a
 * value produces, evaluating them left to right and none after that one. One
 * of the internal objects that `Translator` makes from a parsed expression.
 */
export class VoidWranglerExec {
  /** @type {ReadonlyArray<ExpressionExec>} The expressions, two or more. */
  #operands;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<ExpressionExec>} operands The wrangler's expressions,
   *   translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(operands, span) {
    this.#operands = Object.freeze([...operands]);
    this.#span     = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this wrangler carries (that
   * it produces `void` where one is required), or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the expressions in the given frame, left to right, up to the
   * first which produces a value, which is the result. An error in any of
   * them is that expression's own.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} The result, or `null` if no expression
   *   produces a value.
   * @throws {FlanRuntimeError} Thrown if an expression which is evaluated
   *   fails.
   */
  evaluateElseNull(frame) {
    try {
      const operands = this.#operands;
      let   result   = operands[0].evaluateElseNull(frame);

      for (let i = 1; (result === null) && (i < operands.length); i++) {
        result = operands[i].evaluateElseNull(frame);
      }

      return result;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
