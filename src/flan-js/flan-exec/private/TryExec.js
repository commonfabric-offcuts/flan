import { FlanRuntimeError } from '@this/error';

import { BreakSignal } from '#p/BreakSignal';
import { ErrorValues } from '#p/ErrorValues';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a `Try`: what evaluating one does, which is to
 * evaluate its body, and if the body throws an `Error` (or a problem which
 * becomes one here) and there is a handler, to evaluate the handler with the
 * error stored in the catch slot, if any; and on every way out, to evaluate the
 * `finally` expression, if any, and discard its value. Anything else thrown (a
 * breaker's signal, an error which is not an `Error`) passes through.
 *
 * A breaking value (see `BreakSignal`) which the body or the handler gives
 * is what the `try` produces, the `finally` expression evaluated first. One
 * which the `finally` expression gives, if it is checked for one, is what
 * the `try` produces instead of the body's or handler's value or error, as
 * an escape thrown there would be.
 *
 * What ends the vat (an error past one of the implementation's limits, or a
 * failure of the engine, say; see {@link ErrorValues.endsVat}) passes straight
 * through: neither the handler nor the `finally` expression is evaluated,
 * since once the run is ending, as little of the program as possible runs
 * before it ends.
 */
export class TryExec {
  /** @type {ExpressionExec} The body. */
  #body;

  /**
   * @type {number} The local slot index in `frame.locals` for the caught
   * error, or `-1` if there is no catch name.
   */
  #catchSlot;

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
   * @param {number} catchSlot The local slot index for the catch name, or
   *   `-1` if there is none.
   * @param {?ExpressionExec} handler The handler, or `null`.
   * @param {?ExpressionExec} finallyExec The `finally` expression, or `null`.
   * @param {?FlanSpan} span The span, or that of the nearest part around this
   *   which has one, or `null` for none.
   * @param {boolean} [checksFinally] Whether the `finally` expression's value
   *   may be a breaking value.
   */
  constructor(body, catchSlot, handler, finallyExec, span,
      checksFinally = false) {
    this.#body          = body;
    this.#catchSlot     = catchSlot;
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
   * @param {ExecFrame} frame The activation frame.
   * @returns {*} What the body or the handler produces, or `null` for
   *   `void`; or a breaking value which one of them, or the `finally`
   *   expression, gives.
   */
  evaluateElseNull(frame) {
    try {
      let result = null;
      let thrown = null;

      try {
        result = this.#evaluateBody(frame);
      } catch (e) {
        thrown = { error: e };
      }

      const finallyExec = this.#finally;

      if (finallyExec !== null) {
        if ((thrown !== null) && ErrorValues.endsVat(thrown.error)) {
          // The run is ending: no more of the program runs.
          throw thrown.error;
        }

        const finallyValue = finallyExec.evaluateElseNull(frame);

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
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Evaluates the body, and the handler if the body throws an `Error` (or a
   * problem which becomes one here) and there is one.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {*} What the body or the handler produces, or `null` for
   *   `void`.
   */
  #evaluateBody(frame) {
    try {
      return this.#body.evaluateElseNull(frame);
    } catch (e) {
      const handler = this.#handler;

      if (handler === null) {
        throw e;
      }

      // The error becomes an `Error` here, so nothing outside this could
      // locate it after.
      const carrier = ErrorValues.carrierOf(
        FlanRuntimeError.withSpan(e, this.#span), frame.iotaFactory);
      const error   = (carrier instanceof FlanRuntimeError)
        ? carrier.value
        : null;

      if (error === null) {
        throw carrier;
      }

      if (this.#catchSlot >= 0) {
        frame.locals[this.#catchSlot] = error;
      }

      return handler.evaluateElseNull(frame);
    }
  }

  static {
    Object.freeze(this);
  }
}
