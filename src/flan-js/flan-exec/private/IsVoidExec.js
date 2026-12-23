import { FabricBoolean } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of an `IsVoid`: what evaluating one does, which is to
 * evaluate its expression, fully, and produce `true` if that produced
 * `void`, or `false` if it produced one, discarding the value. One of the
 * internal objects that `Translator` makes from a parsed expression.
 */
export class IsVoidExec {
  /** @type {ExpressionExec} The expression tested. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} expr The expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(expr, span) {
    this.#expr = expr;
    this.#span = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this test carries, or
   * `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the expression, and tells whether it produced `void`.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {FabricBoolean} `true` if it produced `void`, else `false`.
   */
  evaluateElseNull(frame) {
    try {
      return (this.#expr.evaluateElseNull(frame) === null)
        ? FabricBoolean.TRUE
        : FabricBoolean.FALSE;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
