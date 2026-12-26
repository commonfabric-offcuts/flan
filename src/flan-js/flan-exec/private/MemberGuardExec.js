import { FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { GuardUtil } from '#p/GuardUtil';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/FunctionExec').ResolvedGuards} ResolvedGuards */
/** @typedef {import('#p/GuardedCell').GuardedCell} GuardedCell */

/**
 * Evaluates a guard in text order during instance construction or class static
 * initialization. Four modes:
 *
 * * `store`: evaluates a `const` member's guard and saves it into a hidden
 *   local slot of the constructor's (or static constructor's) frame, for a
 *   member assigned later by the constructor body or static block (zero
 *   per-object or per-class storage).
 * * `checkCell`: evaluates a `const` member's guard and immediately checks the
 *   already-bound value in a captured member `Cell` (for an instance variable
 *   bound by a constructor argument), skipping `void` (`null`).
 * * `initCell`: evaluates a `let` member's guard and sets it on its deferred
 *   `GuardedCell` (`frame.captures[slot].initGuard(...)`), also checking any
 *   pending constructor argument already stored in the cell.
 * * `storeStaticGuard`: evaluates a static-member-scoped argument or result
 *   guard on a static method or static helper function at the end of the
 *   static declaration phase (just before the static block), writing the guard
 *   into that class part's target slot in `frame.captures[slot][targetIndex]`.
 *
 * Implements `evaluateElseNull` so `BlockExec` executes it directly alongside
 * statements without adding any branch to `BlockExec`'s statement loop.
 */
export class MemberGuardExec {
  /** @type {'store'|'checkCell'|'initCell'|'storeStaticGuard'} The mode. */
  #mode;

  /** @type {ExpressionExec} The translated guard expression. */
  #guard;

  /**
   * @type {number} The local slot index (`store`) or capture slot index
   * (`checkCell`, `initCell`, and `storeStaticGuard`).
   */
  #slot;

  /**
   * @type {?FlanSpan} The span to locate check errors with (`checkCell` and
   * `initCell`).
   */
  #checkSpan;

  /**
   * @type {number} Target index into `frame.captures[#slot]` for
   * `storeStaticGuard`, or `-1` otherwise.
   */
  #targetIndex;

  /**
   * Constructs an instance. Use {@link #store}, {@link #checkCell},
   * {@link #initCell}, or {@link #storeStaticGuard}.
   *
   * @param {'store'|'checkCell'|'initCell'|'storeStaticGuard'} mode The mode.
   * @param {ExpressionExec} guard The translated guard expression.
   * @param {number} slot The local or capture slot index.
   * @param {?FlanSpan} checkSpan The span for check errors, or `null`.
   * @param {number} [targetIndex] Target index for `storeStaticGuard`, or `-1`.
   */
  constructor(mode, guard, slot, checkSpan, targetIndex = -1) {
    this.#mode        = mode;
    this.#guard       = guard;
    this.#slot        = slot;
    this.#checkSpan   = checkSpan;
    this.#targetIndex = targetIndex;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?FlanSpan} The guard's span, or `null`. */
  get span() {
    return this.#guard.span;
  }

  /**
   * Evaluates the guard (failing at its span if unbound or `void`), and either
   * stores it into `frame.locals[slot]`, checks `frame.captures[slot].value`,
   * initializes `frame.captures[slot]`'s `GuardedCell` guard, or stores it
   * into the static-member guard target at
   * `frame.captures[slot][targetIndex]`.
   *
   * @param {ExecFrame} frame The constructor's activation frame.
   * @returns {?BaseFabricValue} Always `null` (`void`).
   */
  evaluateElseNull(frame) {
    const guardSpan = this.#guard.span;
    let   guard;

    try {
      guard = Evaluation.valueOf(this.#guard, frame,
        MemberGuardExec.GUARD_USE);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, guardSpan);
    }

    switch (this.#mode) {
      case 'store': {
        frame.locals[this.#slot] = guard;
        break;
      }

      case 'checkCell': {
        const value = frame.captures[this.#slot].value;

        if (value !== null) {
          GuardUtil.check(guard, value, this.#checkSpan);
        }
        break;
      }

      case 'initCell': {
        /** @type {GuardedCell} */ (frame.captures[this.#slot])
          .initGuard(guard, this.#checkSpan);
        break;
      }

      case 'storeStaticGuard': {
        const target = frame.captures[this.#slot][this.#targetIndex];

        MemberGuardExec.setGuard(target.resolved, target.argIndex, guard);
        target.resolved.resolve = null;
        break;
      }
    }

    return null;
  }

  //
  // Static members
  //

  /**
   * @type {string} What a guard expression is for, in the error for one which
   * produces `void`.
   */
  static GUARD_USE = 'the receiver of a method call';

  /**
   * Sets one of a function's evaluated guards.
   *
   * @param {ResolvedGuards} resolved The function's guards.
   * @param {number} argIndex The index of its argument, or `-1` for the guard
   *   of its result.
   * @param {BaseFabricValue} guard The guard.
   */
  static setGuard(resolved, argIndex, guard) {
    if (argIndex >= 0) {
      /** @type {Array<?BaseFabricValue>} */ (resolved.args)[argIndex] = guard;
    } else {
      resolved.result = guard;
    }
  }

  /**
   * Makes an executor that evaluates `guard` and saves the value in
   * `frame.locals[localSlot]`.
   *
   * @param {ExpressionExec} guard The translated guard expression.
   * @param {number} localSlot The hidden local slot index.
   * @returns {MemberGuardExec} The executor.
   */
  static store(guard, localSlot) {
    return new MemberGuardExec('store', guard, localSlot, null);
  }

  /**
   * Makes an executor that evaluates `guard` and immediately checks
   * `frame.captures[captureSlot].value` (if non-`void`) at `checkSpan`.
   *
   * @param {ExpressionExec} guard The translated guard expression.
   * @param {number} captureSlot The member cell's capture slot index.
   * @param {?FlanSpan} checkSpan The span for check errors, or `null`.
   * @returns {MemberGuardExec} The executor.
   */
  static checkCell(guard, captureSlot, checkSpan) {
    return new MemberGuardExec('checkCell', guard, captureSlot, checkSpan);
  }

  /**
   * Makes an executor that evaluates `guard` and initializes the deferred
   * `GuardedCell` at `frame.captures[captureSlot]`, checking any pending
   * constructor argument value at `checkSpan`.
   *
   * @param {ExpressionExec} guard The translated guard expression.
   * @param {number} captureSlot The guarded member cell's capture slot index.
   * @param {?FlanSpan} checkSpan The span for check errors, or `null`.
   * @returns {MemberGuardExec} The executor.
   */
  static initCell(guard, captureSlot, checkSpan) {
    return new MemberGuardExec('initCell', guard, captureSlot, checkSpan);
  }

  /**
   * Makes an executor that evaluates a static-member-scoped `guard` at the end
   * of the static declaration phase and writes it into the target descriptor
   * at `frame.captures[captureSlot][targetIndex]`.
   *
   * @param {ExpressionExec} guard The translated guard expression.
   * @param {number} captureSlot Capture slot of the static part's target list.
   * @param {number} targetIndex Index into that target list.
   * @returns {MemberGuardExec} The executor.
   */
  static storeStaticGuard(guard, captureSlot, targetIndex) {
    return new MemberGuardExec('storeStaticGuard', guard, captureSlot, null,
      targetIndex);
  }

  static {
    Object.freeze(this);
  }
}
