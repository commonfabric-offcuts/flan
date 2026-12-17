import { FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { TypeCheck } from '#p/TypeCheck';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * Evaluates a typed `const` class member's type annotation in text order during
 * instance construction or class static initialization. Two modes:
 *
 * * `store`: evaluates the type and saves it into a hidden local slot of the
 *   constructor's (or static constructor's) frame, for a member assigned later
 *   by the constructor body or static block (zero per-object or per-class
 *   storage).
 * * `checkCell`: evaluates the type and immediately checks the already-bound
 *   value in a captured member `Cell` (for an instance variable bound by a
 *   constructor argument), skipping `void` (`null`).
 *
 * Implements `evaluateElseNull` so `BlockExec` executes it directly alongside
 * statements without adding any branch to `BlockExec`'s statement loop.
 */
export class MemberTypeExec {
  /** @type {ExpressionExec} The translated type expression. */
  #type;

  /**
   * @type {number} The local slot index (when `#check` is `false`) or capture
   * slot index of the member's `Cell` (when `#check` is `true`).
   */
  #slot;

  /** @type {boolean} Whether to check the cell immediately (`checkCell`). */
  #check;

  /** @type {?FlanSpan} The span to locate check errors with (`checkCell`). */
  #checkSpan;

  /**
   * Constructs an instance. Use {@link #store} or {@link #checkCell}.
   *
   * @param {ExpressionExec} type The translated type expression.
   * @param {number} slot The local or capture slot index.
   * @param {boolean} check Whether to check the captured cell immediately.
   * @param {?FlanSpan} checkSpan The span for check errors, or `null`.
   */
  constructor(type, slot, check, checkSpan) {
    this.#type      = type;
    this.#slot      = slot;
    this.#check     = check;
    this.#checkSpan = checkSpan;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?FlanSpan} The type annotation's span, or `null`. */
  get span() {
    return this.#type.span;
  }

  /**
   * Evaluates the type (failing at its span if unbound or `void`), and either
   * stores it into `frame.locals[slot]` or checks `frame.captures[slot].value`.
   *
   * @param {ExecFrame} frame The constructor's activation frame.
   * @returns {?BaseFabricValue} Always `null` (`void`).
   */
  evaluateElseNull(frame) {
    const typeSpan = this.#type.span;
    let   predicate;

    try {
      predicate = Evaluation.valueOf(this.#type, frame,
        MemberTypeExec.#PREDICATE_USE);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, typeSpan);
    }

    if (this.#check) {
      const value = frame.captures[this.#slot].value;

      if (value !== null) {
        TypeCheck.check(predicate, value, this.#checkSpan);
      }
    } else {
      frame.locals[this.#slot] = predicate;
    }

    return null;
  }

  //
  // Static members
  //

  /**
   * @type {string} What a type expression is for, in the error for one which
   * produces `void`.
   */
  static #PREDICATE_USE = 'the receiver of a method call';

  /**
   * Makes an executor that evaluates `type` and saves the value in
   * `frame.locals[localSlot]`.
   *
   * @param {ExpressionExec} type The translated type expression.
   * @param {number} localSlot The hidden local slot index.
   * @returns {MemberTypeExec} The executor.
   */
  static store(type, localSlot) {
    return new MemberTypeExec(type, localSlot, false, null);
  }

  /**
   * Makes an executor that evaluates `type` and immediately checks
   * `frame.captures[captureSlot].value` (if non-`void`) at `checkSpan`.
   *
   * @param {ExpressionExec} type The translated type expression.
   * @param {number} captureSlot The member cell's capture slot index.
   * @param {?FlanSpan} checkSpan The span for check errors, or `null`.
   * @returns {MemberTypeExec} The executor.
   */
  static checkCell(type, captureSlot, checkSpan) {
    return new MemberTypeExec(type, captureSlot, true, checkSpan);
  }

  static {
    Object.freeze(this);
  }
}
