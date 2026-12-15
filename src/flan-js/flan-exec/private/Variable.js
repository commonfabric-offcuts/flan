import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';

/**
 * A variable: the mutable cell a captured mutable declaration (`let`) or a
 * class member variable binds its slot to, which holds a value, or `void` if
 * the variable may hold `void`. Because the frame slot holds the cell itself,
 * every closure that captures the slot shares the cell and sees every
 * assignment.
 */
export class Variable {
  /** @type {?BaseFabricValue} The value, or `null` for `void`. */
  #value;

  /** @type {boolean} Whether the variable may hold `void`. */
  #opt;

  /**
   * Constructs an instance.
   *
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional variable may hold.
   * @param {boolean} [opt] Whether the variable may hold `void`
   *   (`false` by default).
   */
  constructor(value, opt = false) {
    this.#opt   = opt;
    this.#value = Variable.#checkValue(value, opt);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the variable may hold `void` (whether it was
   * declared `let ?<name>`).
   */
  get opt() {
    return this.#opt;
  }

  /** @returns {?BaseFabricValue} The value, or `null` for `void`. */
  get value() {
    return this.#value;
  }

  /**
   * Sets the value.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`, which
   *   only an optional variable may hold.
   */
  set value(value) {
    this.#value = Variable.#checkValue(value, this.#opt);
  }

  //
  // Static members
  //

  /**
   * Checks a value for a variable: a value, or `null` for `void` if the
   * variable may hold it.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @param {boolean} opt Whether the variable may hold `void`.
   * @returns {?BaseFabricValue} `value`.
   */
  static #checkValue(value, opt) {
    if (value === null) {
      if (!opt) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
