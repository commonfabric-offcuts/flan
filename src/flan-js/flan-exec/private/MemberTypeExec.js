import { FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { TypeCheck } from '#p/TypeCheck';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * Evaluates a type annotation in text order during instance construction or
 * class static initialization. Three modes:
 *
 * * `store`: evaluates a `const` member's type and saves it into a hidden
 *   local slot of the constructor's (or static constructor's) frame, for a
 *   member assigned later by the constructor body or static block (zero
 *   per-object or per-class storage).
 * * `checkCell`: evaluates a `const` member's type and immediately checks the
 *   already-bound value in a captured member `Cell` (for an instance variable
 *   bound by a constructor argument), skipping `void` (`null`).
 * * `storeStaticType`: evaluates a static-member-scoped argument or result
 *   type on a static method or static helper function at the end of the static
 *   declaration phase (just before the static block), writing the predicate
 *   into that class part's target slot in `frame.captures[slot][targetIndex]`.
 *
 * Implements `evaluateElseNull` so `BlockExec` executes it directly alongside
 * statements without adding any branch to `BlockExec`'s statement loop.
 */
export class MemberTypeExec {
  /** @type {ExpressionExec} The translated type expression. */
  #type;

  /**
   * @type {number} The local slot index (`store`) or capture slot index
   * (`checkCell` and `storeStaticType`).
   */
  #slot;

  /** @type {boolean} Whether to check the cell immediately (`checkCell`). */
  #check;

  /** @type {?FlanSpan} The span to locate check errors with (`checkCell`). */
  #checkSpan;

  /**
   * @type {number} Target index into `frame.captures[#slot]` for
   * `storeStaticType`, or `-1` otherwise.
   */
  #targetIndex;

  /**
   * Constructs an instance. Use {@link #store}, {@link #checkCell}, or
   * {@link #storeStaticType}.
   *
   * @param {ExpressionExec} type The translated type expression.
   * @param {number} slot The local or capture slot index.
   * @param {boolean} check Whether to check the captured cell immediately.
   * @param {?FlanSpan} checkSpan The span for check errors, or `null`.
   * @param {number} [targetIndex] Target index for `storeStaticType`, or `-1`.
   */
  constructor(type, slot, check, checkSpan, targetIndex = -1) {
    this.#type        = type;
    this.#slot        = slot;
    this.#check       = check;
    this.#checkSpan   = checkSpan;
    this.#targetIndex = targetIndex;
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
   * stores it into `frame.locals[slot]`, checks `frame.captures[slot].value`,
   * or stores it into the static-member predicate target at
   * `frame.captures[slot][targetIndex]`.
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

    if (this.#targetIndex >= 0) {
      const target = frame.captures[this.#slot][this.#targetIndex];

      if (target.argIndex >= 0) {
        target.resolved.args[target.argIndex] = predicate;
      } else {
        target.resolved.result = predicate;
      }
    } else if (this.#check) {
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

  /**
   * Makes an executor that evaluates a static-member-scoped `type` at the end
   * of the static declaration phase and writes it into the target descriptor
   * at `frame.captures[captureSlot][targetIndex]`.
   *
   * @param {ExpressionExec} type The translated type expression.
   * @param {number} captureSlot Capture slot of the static part's target list.
   * @param {number} targetIndex Index into that target list.
   * @returns {MemberTypeExec} The executor.
   */
  static storeStaticType(type, captureSlot, targetIndex) {
    return new MemberTypeExec(type, captureSlot, false, null, targetIndex);
  }

  static {
    Object.freeze(this);
  }
}
