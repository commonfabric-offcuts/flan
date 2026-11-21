import { FabrivalArgumentError } from '@this/error';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';

/**
 * A `FabricValue` of type `string`: a sequence of Unicode code points, held
 * as a JS string (which may contain unpaired surrogates). Length and indexing
 * are by code point, not UTF-16 code unit.
 */
export class FabricString extends BaseFabricValue {
  /** @type {string} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {string} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'string') {
      throw FabrivalArgumentError.mustBe('value', 'string');
    }

    this.#value = value;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} The display width, in columns: the cells the string
   * occupies on one line, as {@link TextWidth.of} measures it.
   */
  get displayWidth() {
    return TextWidth.of(this.#value);
  }

  /**
   * @returns {number} The length, in code points: counted in place, so that
   * it costs no memory however long the string is.
   */
  get length() {
    const value = this.#value;

    if (!FabricString.#SURROGATE_REGEX.test(value)) {
      return value.length;
    }

    let result = 0;

    for (let i = 0; i < value.length; i++) {
      result++;

      if (FabricString.#isPairAt(value, i)) {
        i++;
      }
    }

    return result;
  }

  /** @returns {number} The length, in code points (same as `length`). */
  get size() {
    return this.length;
  }

  /** @returns {string} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  /**
   * Order by code point, an unpaired surrogate counting as its own code
   * point: the order record keys are kept in.
   *
   * @override
   */
  _impl_compare(other) {
    const { value } = /** @type {FabricString} */ (other);

    return StringUtil.compareStrings(this.#value, value);
  }

  /**
   * @returns {FabricInt} The model method `get displayWidth`: the display
   * width in columns.
   */
  ['_model_get displayWidth']() {
    return FabricInt.from(this.displayWidth);
  }

  /** @returns {FabricInt} The model method `get length`: the length. */
  ['_model_get length']() {
    return FabricInt.from(this.length);
  }

  /** @returns {FabricInt} The model method `get size`: the size. */
  ['_model_get size']() {
    return FabricInt.from(this.length);
  }

  /**
   * Gets the code point at the given index, as a one-code-point string.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {FabricString} The code point.
   */
  ['_model_op []'](key) {
    const value = this.#value;
    const index = this._prot_indexFromKey(key, this.length);

    if (!FabricString.#SURROGATE_REGEX.test(value)) {
      return new FabricString(value[index]);
    }

    // Walk to the code point, in place.
    let at = 0;

    for (let i = 0; i < index; i++) {
      at += FabricString.#isPairAt(value, at) ? 2 : 1;
    }

    return new FabricString(
      value.slice(at, at + (FabricString.#isPairAt(value, at) ? 2 : 1)));
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'string';

  /**
   * @type {RegExp} Matcher for a surrogate, either half. A string without one
   * has a code point per code unit.
   */
  static #SURROGATE_REGEX = /[\ud800-\udfff]/;

  /**
   * Gets an instance for the given value, which may be a JS `string` or
   * already a `FabricString` (in which case it is returned as is). This is
   * the lenient form for constructors and factories that accept either.
   *
   * @param {string|FabricString} value The value.
   * @returns {FabricString} The corresponding instance.
   * @throws {FabrivalArgumentError} Thrown if `value` is neither.
   */
  static from(value) {
    if (value instanceof FabricString) {
      return value;
    } else if (typeof value === 'string') {
      return new FabricString(value);
    }

    throw FabrivalArgumentError.mustBeOneOf('value', ['string', 'FabricString']);
  }

  /**
   * Indicates whether a surrogate pair (a high surrogate followed by a low
   * one, which together are one code point) starts at an index.
   *
   * @param {string} value The string.
   * @param {number} at The index.
   * @returns {boolean} `true` iff so.
   */
  static #isPairAt(value, at) {
    const c = value.charCodeAt(at);

    if ((c < 0xd800) || (c > 0xdbff)) {
      return false;
    }

    const next = value.charCodeAt(at + 1);

    return (next >= 0xdc00) && (next <= 0xdfff);
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
