import { FlanRuntimeError } from '@this/error';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * An expression with the span of a part of the program around it, for a part
 * which has no executable form of its own: a program around its body, or a
 * node which `Translator` fuses with the one around it, such as the message of
 * a call. What evaluating one does is to evaluate the expression, and locate an
 * error of it which nothing in it located at that part. One of the internal
 * objects that `Translator` makes from a parsed program.
 */
export class LocatedExec {
  /** @type {ExpressionExec} The expression, translated. */
  #expr;

  /** @type {FlanSpan} The span of the part around it. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} expr The expression, translated.
   * @param {FlanSpan} span The span of the part around it.
   */
  constructor(expr, span) {
    this.#expr = expr;
    this.#span = span;
    Object.freeze(this);
  }

  /** @returns {FlanSpan} The expression's span, or else the part's. */
  get span() {
    return this.#expr.span ?? this.#span;
  }

  /**
   * Evaluates the expression.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {*} What it produces, or `null` for `void`.
   */
  evaluateElseNull(frame) {
    try {
      return this.#expr.evaluateElseNull(frame);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
