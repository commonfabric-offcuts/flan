import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricChar } from '#x/FabricChar';

/** @typedef {import('#x/FabricString').FabricString} FabricString */

/**
 * A `FabricValue` of type `symbol`: a name used as a value, like a Lisp symbol
 * or a registered JS `Symbol`. Two symbols with the same string are equal. A
 * symbol's string is at most {@link #MAX_LENGTH} code points, so that symbols
 * are names and keys, and arbitrary text is a string.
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
      throw FlanArgError.mustBe('string', 'string');
    } else if (FabricSymbol.isTooLong(string)) {
      throw FlanRuntimeError.symbolTooLong(FabricSymbol.MAX_LENGTH);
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

    return FlanText.compare(this.string, string);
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

  /**
   * The method `op as`, a symbol's side of the coercion protocol (see the
   * intrinsics object's `infix as`): the symbol's string, as the getter
   * `string` gives it, or the `char` which is the whole of that. For any other
   * target, there is no answer.
   *
   * @param {BaseFabricValue} cls The target.
   * @returns {?(FabricChar|FabricString)} The converted value, or `null`
   *   (`void`) for no answer.
   * @throws {FlanRuntimeError} Thrown if the target is the class of `char` but
   *   this symbol's string is not one code point.
   */
  ['_model_op as'](cls) {
    switch (BaseFabricValue.typeNameOfTargetElseNull(cls)) {
      case 'char':   return FabricChar.forAs(this, this.#string);
      case 'string': return this['_model_get string']();
      default:       return null;
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} The most code points a symbol's string may have: a rule
   * of the data model, so of every format and Flan alike. A record key is a
   * symbol, so it is held to this too.
   */
  static MAX_LENGTH = 1024;

  /** @override */
  static TYPE_NAME = 'symbol';

  /**
   * Indicates whether a string is too long to be a symbol's: whether it has
   * more than {@link #MAX_LENGTH} code points, counted as a string's length
   * is (a surrogate pair is one code point, and any other surrogate is one
   * by itself). Code points are counted only for a string whose length in code
   * units does not settle it.
   *
   * @param {string} string The string.
   * @returns {boolean} Whether it is too long.
   */
  static isTooLong(string) {
    const max    = FabricSymbol.MAX_LENGTH;
    const length = string.length;

    if (length <= max) {
      return false;
    } else if (length > (max * 2)) {
      // No text's form has more than two code units for each code point.
      return true;
    }

    return FlanText.codePointsOf(string).length > max;
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
