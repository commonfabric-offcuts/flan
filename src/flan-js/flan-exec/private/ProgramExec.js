import { FlanRuntimeError } from '@this/error';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a program's body, as the program evaluates it: what
 * evaluating one does, which is to evaluate the body, and locate an error of it
 * which nothing in it located at the program. One of the internal objects that
 * `Translator` makes from a parsed program.
 */
export class ProgramExec {
  /** @type {ExpressionExec} The body, translated. */
  #body;

  /** @type {FlanSpan} The program's span. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} body The body, translated.
   * @param {FlanSpan} span The program's span.
   */
  constructor(body, span) {
    this.#body = body;
    this.#span = span;
    Object.freeze(this);
  }

  /** @returns {FlanSpan} The body's span, or the program's if it has none. */
  get span() {
    return this.#body.span ?? this.#span;
  }

  /**
   * Evaluates the body.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {*} What the body produces, or `null` for `void`.
   */
  evaluateElseNull(frame) {
    try {
      return this.#body.evaluateElseNull(frame);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
