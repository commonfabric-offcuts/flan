import { FlanRuntimeError } from '@this/error';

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
 * An error which ends the run (past one of the implementation's limits, see
 * {@link ErrorValues.endsRun}) passes through the handler, and the `finally`
 * expression is evaluated as it passes, but cannot stop it: whatever the
 * `finally` expression throws then (an error, or a breaker's signal, from
 * a `return`, a `break`, or `exit`) is dropped, and the error goes on.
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
   * Constructs an instance.
   *
   * @param {ExpressionExec} body The body.
   * @param {?string} catchName The catch name, or `null`.
   * @param {?ExpressionExec} handler The handler, or `null`.
   * @param {?ExpressionExec} finallyExec The `finally` expression, or `null`.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(body, catchName, handler, finallyExec, span) {
    this.#body      = body;
    this.#catchName = catchName;
    this.#handler   = handler;
    this.#finally   = finallyExec;
    this.#span      = span;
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
   *   `void`.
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
        try {
          finallyExec.evaluateElseNull(env);
        } catch {
          // Dropped: the error which ends the run goes on.
        }
      } else {
        finallyExec.evaluateElseNull(env);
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
