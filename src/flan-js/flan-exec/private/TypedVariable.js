import { BaseFabricValue } from '@this/data-model';

import { TypeCheck } from '#p/TypeCheck';
import { Variable } from '#p/Variable';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * A typed variable cell: a {@link Variable} holding an evaluated type
 * predicate alongside its mutable value. Every typed `let` declaration
 * allocates one (even when uncaptured), evaluating its type once just before
 * the initializer; every write — the initial value and every later assignment
 * (including from closures that capture the cell) — goes through its checking
 * store.
 */
export class TypedVariable extends Variable {
  /**
   * @type {?BaseFabricValue} The evaluated type predicate, or `null` if the
   * type expression produced `void`.
   */
  #predicate;

  /**
   * Constructs an instance, checking any non-`void` initial value against
   * `predicate` before storing it.
   *
   * @param {?BaseFabricValue} predicate The evaluated type predicate, or
   *   `null` if the type expression produced `void`.
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional variable may hold.
   * @param {boolean} [opt] Whether the variable may hold `void`
   *   (`false` by default).
   * @param {?FlanSpan} [span] The span to locate errors from checking the
   *   initial value, or `null` (the default) for none.
   */
  constructor(predicate, value, opt = false, span = null) {
    if (predicate !== null) {
      BaseFabricValue.mustBeValue(predicate);
    }

    if (value !== null) {
      TypeCheck.check(predicate, value, span);
    }

    super(value, opt);
    this.#predicate = predicate;
  }

  /**
   * @returns {?BaseFabricValue} The evaluated type predicate, or `null` if the
   * type expression produced `void`.
   */
  get predicate() {
    return this.#predicate;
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

    this.value = value;
  }

  static {
    Object.freeze(this);
  }
}
