import { FabrivalArgumentError } from '@this/error';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricString } from '#x/FabricString';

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
   * @param {string|FabricString} string The symbol's string.
   */
  constructor(string) {
    super();

    if (string instanceof FabricString) {
      this.#string = string.value;
    } else if (typeof string === 'string') {
      this.#string = string;
    } else {
      throw FabrivalArgumentError.mustBeOneOf(
        'value', ['string', 'FabricString']);
    }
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

  /** @returns {FabricString} The model method `get string`: the string. */
  ['_model_get string']() {
    return new FabricString(this.#string);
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
