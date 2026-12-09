import { FlanRuntimeError } from '@this/error';

import { BreakSignal } from '#p/BreakSignal';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Loop`: what evaluating a loop does, which is to
 * evaluate its expression again and again, forever, discarding what each
 * evaluation produces, until an escape (or an error) ends it. One of the
 * internal objects that `Translator` makes from a parsed expression.
 *
 * If the expression's value may be a breaking value (see `BreakSignal`), it
 * is checked: a breaking value ends the loop, which hands it on.
 */
export class LoopExec {
  /** @type {ExpressionExec} The expression evaluated on each iteration. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /** @type {boolean} Whether the expression's value may be a breaking value. */
  #checks;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} expr The expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [checks] Whether the expression's value may be a
   *   breaking value.
   */
  constructor(expr, span, checks = false) {
    this.#expr   = expr;
    this.#span   = span;
    this.#checks = checks;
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
   * returns only with a breaking value the expression gives, if it is
   * checked for one; otherwise an escape thrown by the expression (or an
   * error) is what ends it, and goes on out.
   *
   * @param {Environment} env The environment.
   * @returns {BreakSignal} The breaking value the expression gave.
   * @throws {*} Whatever the expression throws: an escape, or a
   *   {@link FlanRuntimeError}.
   */
  evaluateElseNull(env) {
    const expr   = this.#expr;
    const checks = this.#checks;

    try {
      for (;;) {
        const value = expr.evaluateElseNull(env);

        if (checks && (value instanceof BreakSignal)) {
          return value;
        }
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
