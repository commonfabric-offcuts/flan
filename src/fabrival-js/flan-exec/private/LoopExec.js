import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Loop`: what evaluating a loop does, which is to
 * evaluate its expression again and again, forever, discarding what each
 * evaluation produces, until an escape (or an error) ends it. One of the
 * internal objects that `Translator` makes from a parsed expression.
 */
export class LoopExec {
  /** @type {ExpressionExec} The expression evaluated on each iteration. */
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
   * @returns {?FlanSpan} The span an error about this loop carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the expression in the given environment, again and again. It
   * never returns normally: an escape thrown by the expression (or an error)
   * is what ends it, and goes on out.
   *
   * @param {Environment} env The environment.
   * @returns {never} Never returns.
   * @throws {*} Whatever the expression throws: an escape, or a
   *   {@link FabrivalRuntimeError}.
   */
  evaluateElseNull(env) {
    const expr = this.#expr;

    try {
      for (;;) {
        expr.evaluateElseNull(env);
      }
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
