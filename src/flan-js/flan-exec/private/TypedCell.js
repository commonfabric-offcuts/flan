import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

import { TypeCheck } from '#p/TypeCheck';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * A typed cell: a mutable cell holding an evaluated, non-`void` type
 * predicate alongside its value. Every typed `let` declaration allocates one
 * (even when uncaptured), evaluating its type once just before the
 * initializer; every write -- the initial value and every later assignment
 * (including from closures that capture the cell) -- goes through its checking
 * store. Direct unchecked writes via {@link #value} are rejected so the cell
 * enforces its own invariant.
 *
 * A typed `let` class member (instance or static) starts as a deferred cell
 * ({@link TypedCell.deferred}) whose predicate is `null` until its declaration
 * runs in text order -- keeping "predicate not yet set" distinct from whether
 * the member was declared optional (`#opt`). Any {@link #setChecked} call
 * before the predicate is set fails as an internal error; a constructor
 * argument bound before the initializer phase uses {@link #bindPendingArg} and
 * is checked when {@link #initPredicate} sets the predicate.
 *
 * Kept separate from {@link import('#p/Cell').Cell} so untyped cells stay
 * monomorphic and typed reads/writes touch `#value` directly with no `super`
 * accessor dispatch.
 */
export class TypedCell {
  /**
   * @type {?BaseFabricValue} The evaluated type predicate, or `null` on a
   * deferred class member cell before its declaration runs.
   */
  #predicate;

  /** @type {?BaseFabricValue} The value, or `null` for `void`. */
  #value;

  /** @type {boolean} Whether the cell may hold `void`. */
  #opt;

  /**
   * Constructs an instance. Use {@link TypedCell.of} or
   * {@link TypedCell.deferred} rather than calling this directly.
   *
   * @param {?BaseFabricValue} predicate The evaluated type predicate, or
   *   `null` for a deferred class member cell.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`.
   * @param {boolean} opt Whether the cell may hold `void`.
   */
  constructor(predicate, value, opt) {
    this.#predicate = predicate;
    this.#opt       = opt;
    this.#value     = value;
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the cell may hold `void` (whether its variable
   * was declared `let ?<name>`).
   */
  get opt() {
    return this.#opt;
  }

  /**
   * @returns {?BaseFabricValue} The evaluated type predicate, or `null` on a
   * deferred member cell whose predicate has not been set yet.
   */
  get predicate() {
    return this.#predicate;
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
      'cannot write directly to a `TypedCell`; use `setChecked()`');
  }

  /**
   * Stores a constructor argument's value on a deferred member cell before its
   * declaration runs and sets its predicate. The stored value is checked as
   * soon as {@link #initPredicate} runs at the member's declaration position.
   *
   * @param {?BaseFabricValue} value The constructor argument's value, or
   *   `null` for `void` (allowed only when this cell is optional).
   */
  bindPendingArg(value) {
    if (this.#predicate !== null) {
      throw FlanInternalError.unexpectedState(
        'cannot bind pending argument on a `TypedCell` whose predicate is '
        + 'already set');
    }

    if (value === null) {
      if (!this.#opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
    }

    this.#value = value;
  }

  /**
   * Sets the predicate on a deferred member cell, checking any non-`void`
   * pending constructor argument value already stored in it at `span`.
   *
   * @param {BaseFabricValue} predicate The evaluated type predicate.
   * @param {?FlanSpan} [span] The span to locate any check error on a pending
   *   constructor argument, or `null` (the default) for none.
   */
  initPredicate(predicate, span = null) {
    if (this.#predicate !== null) {
      throw FlanInternalError.unexpectedState(
        'predicate already set on `TypedCell`');
    }

    BaseFabricValue.mustBeValue(predicate);

    if (this.#value !== null) {
      TypeCheck.check(predicate, this.#value, span);
    }

    this.#predicate = predicate;
  }

  /**
   * Sets the predicate and initial value on a deferred member cell (for a
   * typed `let` member with an initializer), checking any non-`void` value
   * against `predicate` at `span` before updating the cell.
   *
   * @param {BaseFabricValue} predicate The evaluated type predicate.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`
   *   (allowed only when this cell is optional).
   * @param {?FlanSpan} [span] The span to locate any check error, or `null`
   *   (the default) for none.
   */
  initWithValue(predicate, value, span = null) {
    if (this.#predicate !== null) {
      throw FlanInternalError.unexpectedState(
        'predicate already set on `TypedCell`');
    }

    BaseFabricValue.mustBeValue(predicate);

    if (value === null) {
      if (!this.#opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      TypeCheck.check(predicate, value, span);
    }

    this.#predicate = predicate;
    this.#value     = value;
  }

  /**
   * Checks any non-`void` value against the cell's type predicate and stores
   * it in the cell. If the check fails, the error is located at `span` and the
   * cell keeps its previous value.
   *
   * @param {?BaseFabricValue} value The value to store, or `null` for `void`
   *   (allowed only when this cell is optional).
   * @param {?FlanSpan} span The span to locate any check error and record as
   *   the call site for `assertAccepts`.
   */
  setChecked(value, span) {
    if (this.#predicate === null) {
      throw FlanInternalError.unexpectedState(
        'cannot write to a `TypedCell` before its predicate is set');
    }

    if (value === null) {
      if (!this.#opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      TypeCheck.check(this.#predicate, value, span);
    }

    this.#value = value;
  }

  //
  // Static members
  //

  /**
   * Makes a typed cell with an evaluated type predicate and initial value,
   * checking any non-`void` initial value against `predicate` before storing
   * it.
   *
   * @param {BaseFabricValue} predicate The evaluated type predicate.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional cell may hold.
   * @param {boolean} [opt] Whether the cell may hold `void`
   *   (`false` by default).
   * @param {?FlanSpan} [span] The span to locate errors from checking the
   *   initial value, or `null` (the default) for none.
   * @returns {TypedCell} The cell.
   */
  static of(predicate, value, opt = false, span = null) {
    BaseFabricValue.mustBeValue(predicate);

    if (value === null) {
      if (!opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      TypeCheck.check(predicate, value, span);
    }

    return new TypedCell(predicate, value, opt);
  }

  /**
   * Makes a deferred typed cell for a typed `let` class member (instance or
   * static), whose predicate is unset (`null`) until its declaration runs in
   * text order while preserving whether the member was declared optional.
   *
   * @param {boolean} [opt] Whether the member was declared `let ?<name>`
   *   (`false` by default).
   * @returns {TypedCell} The deferred cell.
   */
  static deferred(opt = false) {
    return new TypedCell(null, null, opt);
  }

  static {
    Object.freeze(this);
  }
}
