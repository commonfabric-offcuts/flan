import { BaseFabricValue } from '@this/data-model';
import { FlanInternalError } from '@this/error';

import { TypeCheck } from '#p/TypeCheck';
import { Variable } from '#p/Variable';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * A typed variable cell: a {@link Variable} holding an evaluated, non-`void`
 * type predicate alongside its mutable value. Every typed `let` declaration
 * allocates one (even when uncaptured), evaluating its type once just before
 * the initializer; every write -- the initial value and every later assignment
 * (including from closures that capture the cell) -- goes through its checking
 * store. Direct unchecked writes via {@link #value} are rejected so the cell
 * enforces its own invariant.
 */
export class TypedVariable extends Variable {
  /** @type {BaseFabricValue} The evaluated type predicate. */
  #predicate;

  /**
   * Constructs an instance, checking any non-`void` initial value against
   * `predicate` before storing it.
   *
   * @param {BaseFabricValue} predicate The evaluated type predicate.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional variable may hold.
   * @param {boolean} [opt] Whether the variable may hold `void`
   *   (`false` by default).
   * @param {?FlanSpan} [span] The span to locate errors from checking the
   *   initial value, or `null` (the default) for none.
   */
  constructor(predicate, value, opt = false, span = null) {
    BaseFabricValue.mustBeValue(predicate);

    if (value !== null) {
      TypeCheck.check(predicate, value, span);
    }

    super(value, opt);
    this.#predicate = predicate;
  }

  /** @returns {BaseFabricValue} The evaluated type predicate. */
  get predicate() {
    return this.#predicate;
  }

  /** @returns {?BaseFabricValue} The value, or `null` for `void`. */
  get value() {
    return super.value;
  }

  /**
   * Rejects direct unchecked writes; callers must go through
   * {@link #setChecked}.
   *
   * @param {?BaseFabricValue} value_unused Unused.
   */
  set value(value_unused) {
    throw FlanInternalError.unexpectedState(
      'cannot write directly to a `TypedVariable`; use `setChecked()`');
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
    if (value !== null) {
      TypeCheck.check(this.#predicate, value, span);
    }

    super.value = value;
  }

  static {
    Object.freeze(this);
  }
}
