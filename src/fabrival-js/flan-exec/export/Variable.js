import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgError } from '@this/error';

/**
 * A variable: the mutable cell a mutable declaration (`let`) binds its name
 * to, which holds a value, or `void` if the variable may hold `void`. An
 * environment binds the name to the variable itself, not to its value, so
 * every environment made from that one (a closure's included) shares the
 * variable, and sees what an assignment gives it.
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
        throw FabrivalArgError.mustBe('value', 'a value');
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
