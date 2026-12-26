import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

import { GuardUtil } from '#p/GuardUtil';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/Unassigned').Unassigned} Unassigned */

/**
 * A guarded cell: a mutable cell holding an evaluated, non-`void` guard
 * alongside its value. Every guarded `let` declaration allocates one (even
 * when uncaptured), evaluating its guard once just before the initializer;
 * every write -- the initial value and every later assignment (including from
 * closures that capture the cell) -- goes through its checking store. Direct
 * unchecked writes via {@link #value} are rejected so the cell enforces its
 * own invariant.
 *
 * A guarded `let` class member (instance or static) starts as a deferred cell
 * ({@link GuardedCell.deferred}) whose guard is `null` until its declaration
 * runs in text order -- keeping "guard not yet set" distinct from whether the
 * member was declared optional (`#opt`). Any {@link #setChecked} call before
 * the guard is set fails as an internal error; a constructor argument bound
 * before the initializer phase uses {@link #bindPendingArg} and is checked
 * when {@link #initGuard} sets the guard.
 *
 * Kept separate from {@link import('#p/Cell').Cell} so unguarded cells stay
 * monomorphic and guarded reads/writes touch `#value` directly with no `super`
 * accessor dispatch.
 */
export class GuardedCell {
  /**
   * @type {?BaseFabricValue} The evaluated guard, or `null` on a deferred
   * class member cell before its declaration runs.
   */
  #guard;

  /** @type {?BaseFabricValue} The value, or `null` for `void`. */
  #value;

  /** @type {boolean} Whether the cell may hold `void`. */
  #opt;

  /** @type {?Unassigned} As in {@link import('#p/Cell').Cell}. */
  #unassigned;

  /**
   * Constructs an instance. Use {@link GuardedCell.of} or
   * {@link GuardedCell.deferred} rather than calling this directly.
   *
   * @param {?BaseFabricValue} guard The evaluated guard, or `null` for a
   *   deferred class member cell.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`.
   * @param {boolean} opt Whether the cell may hold `void`.
   * @param {?Unassigned} unassigned What a class's variable is until its first
   *   assignment, or `null`.
   */
  constructor(guard, value, opt, unassigned) {
    this.#guard      = guard;
    this.#opt        = opt;
    this.#value      = value;
    this.#unassigned = unassigned;
  }

  //
  // Instance members
  //

  /**
   * @returns {?BaseFabricValue} The evaluated guard, or `null` on a deferred
   * member cell whose guard has not been set yet.
   */
  get guard() {
    return this.#guard;
  }

  /**
   * @returns {boolean} Whether the cell may hold `void` (whether its variable
   * was declared `let ?<name>`).
   */
  get opt() {
    return this.#opt;
  }

  /**
   * @returns {?Unassigned} What the cell is, if it is a class's variable which
   * has not been assigned; or `null` if not.
   */
  get unassigned() {
    return (this.#value === null) ? this.#unassigned : null;
  }

  /** @returns {?BaseFabricValue} The value, or `null` for `void`. */
  get value() {
    return this.#value;
  }

  /**
   * Rejects direct unchecked writes; callers must go through
   * {@link #setChecked}.
   *
   * @param {?BaseFabricValue} value_unused Unused.
   */
  set value(value_unused) {
    throw FlanInternalError.unexpectedState(
      'cannot write directly to a `GuardedCell`; use `setChecked()`');
  }

  /**
   * Stores a constructor argument's value on a deferred member cell before its
   * declaration runs and sets its guard. The stored value is checked as soon
   * as {@link #initGuard} runs at the member's declaration position.
   *
   * @param {?BaseFabricValue} value The constructor argument's value, or
   *   `null` for `void` (allowed only when this cell is optional).
   */
  bindPendingArg(value) {
    if (this.#guard !== null) {
      throw FlanInternalError.unexpectedState(
        'cannot bind pending argument on a `GuardedCell` whose guard is '
        + 'already set');
    }

    if (value === null) {
      if (!this.#opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
    }

    this.#store(value);
  }

  /**
   * Sets the guard on a deferred member cell, checking any non-`void` pending
   * constructor argument value already stored in it at `span`.
   *
   * @param {BaseFabricValue} guard The evaluated guard.
   * @param {?FlanSpan} [span] The span to locate any check error on a pending
   *   constructor argument, or `null` (the default) for none.
   */
  initGuard(guard, span = null) {
    if (this.#guard !== null) {
      throw FlanInternalError.unexpectedState(
        'guard already set on `GuardedCell`');
    }

    BaseFabricValue.mustBeValue(guard);

    if (this.#value !== null) {
      GuardUtil.check(guard, this.#value, span);
    }

    this.#guard = guard;
  }

  /**
   * Sets the guard and initial value on a deferred member cell (for a guarded
   * `let` member with an initializer), checking any non-`void` value against
   * `guard` at `span` before updating the cell.
   *
   * @param {BaseFabricValue} guard The evaluated guard.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`
   *   (allowed only when this cell is optional).
   * @param {?FlanSpan} [span] The span to locate any check error, or `null`
   *   (the default) for none.
   */
  initWithValue(guard, value, span = null) {
    if (this.#guard !== null) {
      throw FlanInternalError.unexpectedState(
        'guard already set on `GuardedCell`');
    }

    BaseFabricValue.mustBeValue(guard);

    if (value === null) {
      if (!this.#opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      GuardUtil.check(guard, value, span);
    }

    this.#guard = guard;
    this.#store(value);
  }

  /**
   * Restores a previously recorded value during REPL checkpoint rollback
   * without re-invoking the guard (the old value was already accepted when
   * it was stored).
   *
   * @param {?BaseFabricValue} value The saved value, or `null` for `void`.
   * @param {?Unassigned} unassigned What {@link #unassigned} was.
   */
  restoreValue(value, unassigned) {
    this.#value      = value;
    this.#unassigned = unassigned ?? this.#unassigned;
  }

  /**
   * Checks any non-`void` value against the cell's guard and stores it in the
   * cell. If the check fails, the error is located at `span` and the cell
   * keeps its previous value.
   *
   * @param {?BaseFabricValue} value The value to store, or `null` for `void`
   *   (allowed only when this cell is optional).
   * @param {?FlanSpan} span The span to locate any check error and record as
   *   the call site for `assertAccepts`.
   */
  setChecked(value, span) {
    if (this.#guard === null) {
      throw FlanInternalError.unexpectedState(
        'cannot write to a `GuardedCell` before its guard is set');
    }

    if (value === null) {
      if (!this.#opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      GuardUtil.check(this.#guard, value, span);
    }

    this.#store(value);
  }

  /**
   * Stores an assigned value, which is checked already.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   */
  #store(value) {
    this.#value = value;

    if (value === null) {
      this.#unassigned = null;
    }
  }

  //
  // Static members
  //

  /**
   * Makes a guarded cell with an evaluated guard and initial value, checking
   * any non-`void` initial value against `guard` before storing it.
   *
   * @param {BaseFabricValue} guard The evaluated guard.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional cell may hold.
   * @param {boolean} [opt] Whether the cell may hold `void`
   *   (`false` by default).
   * @param {?FlanSpan} [span] The span to locate errors from checking the
   *   initial value, or `null` (the default) for none.
   * @returns {GuardedCell} The cell.
   */
  static of(guard, value, opt = false, span = null) {
    BaseFabricValue.mustBeValue(guard);

    if (value === null) {
      if (!opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      GuardUtil.check(guard, value, span);
    }

    return new GuardedCell(guard, value, opt, null);
  }

  /**
   * Makes a deferred guarded cell for a guarded `let` class member (instance
   * or static), whose guard is unset (`null`) until its declaration runs in
   * text order while preserving whether the member was declared optional.
   *
   * @param {boolean} [opt] Whether the member was declared `let ?<name>`
   *   (`false` by default).
   * @param {?Unassigned} [unassigned] What the variable is until its first
   *   assignment, or `null` (the default) not to tell.
   * @returns {GuardedCell} The deferred cell.
   */
  static deferred(opt = false, unassigned = null) {
    return new GuardedCell(null, null, opt, unassigned);
  }

  static {
    Object.freeze(this);
  }
}
