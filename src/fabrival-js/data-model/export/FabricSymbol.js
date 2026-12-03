import { FabrivalArgumentError } from '@this/error';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';

/** @typedef {import('#x/FabricString').FabricString} FabricString */

/**
 * A `FabricValue` of type `symbol`: a name used as a value, like a Lisp symbol
 * or a registered JS `Symbol`. Two symbols with the same string are equal.
 */
export class FabricSymbol extends BaseFabricValue {
  /** @type {string} The symbol's string. */
  #string;

  /**
   * Constructs an instance.
   *
   * @param {string} string The symbol's string.
   */
  constructor(string) {
    super();

    if (typeof string !== 'string') {
      throw FabrivalArgumentError.mustBe('string', 'string');
    }

    this.#string = string;
  }

  //
  // Instance members
  //

  /** @returns {string} The symbol's string. */
  get string() {
    return this.#string;
  }

  /** @override */
  _impl_equals(other) {
    return this.string === other.string;
  }

  /**
   * The order of the two symbols' strings.
   *
   * @override
   */
  _impl_compare(other) {
    const { string } = /** @type {FabricSymbol} */ (other);

    return StringUtil.compareStrings(this.string, string);
  }

  /**
   * @returns {FabricString} The model method `get string`: the string. It is
   * made through the base class, since `FabricString` depends (through
   * `FabricFunction` and `FabricClass`) on this module.
   */
  ['_model_get string']() {
    return /** @type {FabricString} */ (
      this._prot_newString(this.#string));
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'symbol';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
