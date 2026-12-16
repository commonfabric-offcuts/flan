import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

import { TypeCheck } from '#p/TypeCheck';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * A typed variable cell: a mutable cell holding an evaluated, non-`void`
 * type predicate alongside its value. Every typed `let` declaration allocates
 * one (even when uncaptured), evaluating its type once just before the
 * initializer; every write -- the initial value and every later assignment
 * (including from closures that capture the cell) -- goes through its checking
 * store. Direct unchecked writes via {@link #value} are rejected so the cell
 * enforces its own invariant.
 *
 * Kept separate from {@link import('#p/Variable').Variable} so untyped cells
 * stay monomorphic and typed reads/writes touch `#value` directly with no
 * `super` accessor dispatch.
 */
export class TypedVariable {
  /** @type {BaseFabricValue} The evaluated type predicate. */
  #predicate;

  /** @type {?BaseFabricValue} The value, or `null` for `void`. */
  #value;

  /** @type {boolean} Whether the variable may hold `void`. */
  #opt;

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

    if (value === null) {
      if (!opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
      TypeCheck.check(predicate, value, span);
    }

    this.#predicate = predicate;
    this.#opt       = opt;
    this.#value     = value;
  }

  /**
   * @returns {boolean} Whether the variable may hold `void` (whether it was
   * declared `let ?<name>`).
   */
  get opt() {
    return this.#opt;
  }

  /** @returns {BaseFabricValue} The evaluated type predicate. */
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

  static {
    Object.freeze(this);
  }
}
