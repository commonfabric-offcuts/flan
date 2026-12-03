import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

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
  #optional;

  /**
   * Constructs an instance.
   *
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional variable may hold.
   * @param {boolean} [optional] Whether the variable may hold `void`
   *   (`false` by default).
   */
  constructor(value, optional = false) {
    this.#optional = optional;
    this.#value    = Variable.#checkValue(value, optional);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the variable may hold `void` (whether it was
   * declared `let ?<name>`).
   */
  get optional() {
    return this.#optional;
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
    this.#value = Variable.#checkValue(value, this.#optional);
  }

  //
  // Static members
  //

  /**
   * Checks a value for a variable: a value, or `null` for `void` if the
   * variable may hold it.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @param {boolean} optional Whether the variable may hold `void`.
   * @returns {?BaseFabricValue} `value`.
   */
  static #checkValue(value, optional) {
    if (value === null) {
      if (!optional) {
        throw FabrivalArgumentError.mustBe('value', 'a value');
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
