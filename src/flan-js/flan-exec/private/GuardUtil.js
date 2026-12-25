import { FabricClass } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { FabricGuard } from '@this/std-core';

import { CallSite } from '#p/CallSite';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * Checks a value against an already-evaluated, non-`void` guard (a class or an
 * object with an `assertAccepts` method). Shared by `VarDefExec` (guarded
 * declarations), `GuardedCell` (guarded `let` cells), and `GuardCheckExec`
 * (checks within an expression).
 */
export class GuardUtil {
  //
  // Static members
  //

  /** @type {MethodCaller} Caller for a guard's `assertAccepts`. */
  static #ASSERT_ACCEPTS = new MethodCaller('assertAccepts');

  /**
   * Checks `value` against `guard`. Uses the `FabricClass` fast path for
   * classes (built-in or user-defined, since `Class.assertAccepts` cannot be
   * overridden) and calls `.assertAccepts(value)` otherwise. Runtime errors
   * without a span are located at `span`.
   *
   * @param {BaseFabricValue} guard The evaluated guard.
   * @param {BaseFabricValue} value The value to check.
   * @param {?FlanSpan} span The span to locate errors and record as the call
   *   site for `assertAccepts`.
   */
  static check(guard, value, span) {
    // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
    // cannot be overridden, so `isInstance` agrees with `assertAccepts` and
    // throws the same `NotAccepted` error directly.
    if (guard instanceof FabricClass) {
      if (!guard.isInstance(value)) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.notAccepted(
            guard.classNameString, value.className),
          span);
      }

      return;
    } else if (guard instanceof FabricGuard) {
      // Fast path for a built-in `Guard`: `Guard` is final, so its
      // `assertAccepts` cannot be overridden.
      try {
        Frames.state.callSite = GuardUtil.siteOf(span);
        guard.assertAccepts(value);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, span);
      }

      return;
    }

    GuardUtil.#checkOther(guard, value, span);
  }

  /**
   * Makes the site of the call of a guard's `assertAccepts` which checks a
   * value.
   *
   * @param {?FlanSpan} span The span of what is checked, or `null` for none.
   * @returns {CallSite} The site.
   */
  static siteOf(span) {
    return new CallSite(span, GuardUtil.#ASSERT_ACCEPTS.name);
  }

  /**
   * Slow path for non-class guards.
   *
   * @param {BaseFabricValue} guard The evaluated guard.
   * @param {BaseFabricValue} value The value to check.
   * @param {?FlanSpan} span The span to locate errors and record as the call
   *   site for `assertAccepts`.
   */
  static #checkOther(guard, value, span) {
    try {
      const method = GuardUtil.#ASSERT_ACCEPTS.methodFor(guard, 1);

      Frames.state.callSite = GuardUtil.siteOf(span);
      method.call(guard, value);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, span);
    }
  }

  static {
    Object.freeze(this);
  }
}
