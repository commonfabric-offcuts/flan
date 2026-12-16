import { FabricClass } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * Checks a value against an already-evaluated type predicate (a class or an
 * object with an `assertAccepts` method). Shared by `VarDefExec` (typed
 * declarations) and `VarSetExec` (assignments to typed `let` variables).
 */
export class TypeCheck {
  //
  // Static members
  //

  /** @type {MethodCaller} Caller for a type predicate's `assertAccepts`. */
  static #ASSERT_ACCEPTS = new MethodCaller('assertAccepts');

  /**
   * @type {string} What a type predicate expression is for, in the error for
   * one which produces `void`.
   */
  static #PREDICATE_USE = 'the receiver of a method call';

  /**
   * Checks `value` against `predicate`. Uses the `FabricClass` fast path for
   * classes (built-in or user-defined, since `Class.assertAccepts` cannot be
   * overridden) and calls `.assertAccepts(value)` otherwise. Runtime errors
   * without a span are located at `span`.
   *
   * @param {?BaseFabricValue} predicate The evaluated type predicate, or
   *   `null` if the type expression produced `void`.
   * @param {BaseFabricValue} value The value to check.
   * @param {?FlanSpan} span The span to locate errors and record as the call
   *   site for `assertAccepts`.
   */
  static check(predicate, value, span) {
    // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
    // cannot be overridden, so `isInstance` agrees with `assertAccepts` and
    // throws the same `NotAccepted` error directly.
    if (predicate instanceof FabricClass) {
      if (!predicate.isInstance(value)) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.notAccepted(
            predicate.classNameString, value.className),
          span);
      }

      return;
    }

    TypeCheck.#checkOther(predicate, value, span);
  }

  /**
   * Slow path for non-class predicates (including a `void` predicate).
   *
   * @param {?BaseFabricValue} predicate The evaluated type predicate, or
   *   `null` for `void`.
   * @param {BaseFabricValue} value The value to check.
   * @param {?FlanSpan} span The span to locate errors and record as the call
   *   site for `assertAccepts`.
   */
  static #checkOther(predicate, value, span) {
    if (predicate === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(TypeCheck.#PREDICATE_USE),
        span);
    }

    try {
      const method = TypeCheck.#ASSERT_ACCEPTS.methodFor(predicate, 1);

      Frames.state.callSite = span;
      method.call(predicate, value);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, span);
    }
  }

  static {
    Object.freeze(this);
  }
}
