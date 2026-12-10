import { FlanRuntimeError } from '@this/error';

import { BreakSignal } from '#p/BreakSignal';
import { ErrorValues } from '#p/ErrorValues';

/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * The executable form of a `Try`: what evaluating one does, which is to
 * evaluate its body, and if the body throws an `Error` (or a problem which
 * becomes one here) and there is a handler, to evaluate the handler with the
 * error bound to the catch name, if any; and on every way out, to evaluate
 * the `finally` expression, if any, its value going nowhere. Anything else
 * thrown (a breaker's signal, an error which is no `Error`) passes through.
 *
 * A breaking value (see `BreakSignal`) which the body or the handler gives
 * is what the `try` produces, the `finally` expression evaluated first. One
 * which the `finally` expression gives, if it is checked for one, is what
 * the `try` produces instead of the body's or handler's value or error, as
 * an escape thrown there would be.
 *
 * An error which ends the run (past one of the implementation's limits, see
 * {@link ErrorValues.endsRun}) passes straight through: neither the handler
 * nor the `finally` expression is evaluated, since once the run is ending,
 * as little of the program as possible runs before it ends.
 */
export class TryExec {
  /** @type {ExpressionExec} The body. */
  #body;

  /** @type {?string} The catch name, or `null`. */
  #catchName;

  /** @type {?ExpressionExec} The handler, or `null`. */
  #handler;

  /** @type {?ExpressionExec} The `finally` expression, or `null`. */
  #finally;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {boolean} Whether the `finally` expression's value may be a
   * breaking value.
   */
  #checksFinally;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} body The body.
   * @param {?string} catchName The catch name, or `null`.
   * @param {?ExpressionExec} handler The handler, or `null`.
   * @param {?ExpressionExec} finallyExec The `finally` expression, or `null`.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @param {boolean} [checksFinally] Whether the `finally` expression's value
   *   may be a breaking value.
   */
  constructor(body, catchName, handler, finallyExec, span,
      checksFinally = false) {
    this.#body          = body;
    this.#catchName     = catchName;
    this.#handler       = handler;
    this.#finally       = finallyExec;
    this.#span          = span;
    this.#checksFinally = checksFinally;
    Object.freeze(this);
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this.
   *
   * @param {Environment} env The environment.
   * @returns {*} What the body or the handler produces, or `null` for
   *   `void`; or a breaking value which one of them, or the `finally`
   *   expression, gives.
   */
  evaluateElseNull(env) {
    let result = null;
    let thrown = null;

    try {
      result = this.#evaluateBody(env);
    } catch (e) {
      thrown = { error: e };
    }

    const finallyExec = this.#finally;

    if (finallyExec !== null) {
      if ((thrown !== null) && ErrorValues.endsRun(thrown.error)) {
        // The run is ending: no more of the program runs.
        throw thrown.error;
      }

      const finallyValue = finallyExec.evaluateElseNull(env);

      if (this.#checksFinally && (finallyValue instanceof BreakSignal)) {
        // Ends the `try` as an escape thrown here would, whatever the body
        // or handler gave.
        return finallyValue;
      }
    }

    if (thrown !== null) {
      throw thrown.error;
    }

    return result;
  }

  /**
   * Evaluates the body, and the handler if the body throws an `Error` (or a
   * problem which becomes one here) and there is one.
   *
   * @param {Environment} env The environment.
   * @returns {*} What the body or the handler produces, or `null` for
   *   `void`.
   */
  #evaluateBody(env) {
    try {
      return this.#body.evaluateElseNull(env);
    } catch (e) {
      const handler = this.#handler;

      if (handler === null) {
        throw e;
      }

      const carrier = ErrorValues.carrierOf(e, env.iotaFactory);
      const error   = (carrier instanceof FlanRuntimeError)
        ? carrier.value
        : null;

      if (error === null) {
        throw carrier;
      }

      const name = this.#catchName;

      return handler.evaluateElseNull(
        (name === null) ? env : env.with(name, error));
    }
  }

  static {
    Object.freeze(this);
  }
}
