import { FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { GuardUtil } from '#p/GuardUtil';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a `GuardCheck`: what evaluating one does, which is to
 * evaluate its expression, then its guard, and then check the value against the
 * guard and produce it. One of the internal objects that `Translator` makes
 * from a parsed expression.
 */
export class GuardCheckExec {
  /** @type {ExpressionExec} The expression whose value is checked. */
  #expr;

  /** @type {ExpressionExec} The guard. */
  #guard;

  /** @type {boolean} Whether the expression may produce `void`. */
  #opt;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} expr The expression, translated.
   * @param {ExpressionExec} guard The guard, translated.
   * @param {boolean} opt Whether the expression may produce `void`, which is
   *   not checked.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(expr, guard, opt, span) {
    this.#expr  = expr;
    this.#guard = guard;
    this.#opt   = opt;
    this.#span  = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this check carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the expression, then the guard, and checks the value, if there
   * is one, against the guard.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} The value, or `null` if the expression may
   *   produce `void` and did.
   * @throws {FlanRuntimeError} Thrown if the expression or the guard fails, if
   *   either produces `void` where it may not, or if the guard does not accept
   *   the value.
   */
  evaluateElseNull(frame) {
    try {
      const value = this.#opt
        ? this.#expr.evaluateElseNull(frame)
        : Evaluation.valueOf(this.#expr, frame, GuardCheckExec.#VALUE_USE);
      const guard =
        Evaluation.valueOf(this.#guard, frame, GuardCheckExec.#GUARD_USE);

      if (value !== null) {
        GuardUtil.check(guard, value, this.#span);
      }

      return value;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /**
   * @type {string} What the guard is for, in the error for one which produces
   * `void`.
   */
  static #GUARD_USE = 'the receiver of a method call';

  /**
   * @type {string} What the expression's value is for, with its article, in
   * the error for one which produces none.
   */
  static #VALUE_USE = 'the value which a guard checks';

  static {
    Object.freeze(this);
  }
}
