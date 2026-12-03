import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricFunction } from '#x/FabricFunction';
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

  /**
   * The method `endsWith`: whether this string ends with the given one, by
   * code point (so a search string never matches half of a surrogate pair).
   *
   * @param {BaseFabricValue} other The string to look for.
   * @returns {FabricBoolean} The answer.
   */
  _model_endsWith(other) {
    const value  = this.#value;
    const search = FabricString.#searchOf('endsWith', other);
    const at     = value.length - search.length;

    return FabricBoolean.from(value.endsWith(search)
      && !FabricString.#splitsAt(value, at));
  }

  /**
   * The method `op ?[]`, which a bracket form (`x[k]`) calls in a position
   * which accepts `void`: the code point at the given code-point index, as a
   * string, or `void` if the index is out of range (negative included). The
   * lookup of `op []`, with `void` in place of that error.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {?FabricString} The code point, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not an `int`.
   */
  ['_model_op ?[]'](key) {
    const index = this._prot_getIndexElseNull(key, this.length);

    return (index === null) ? null : this.#codePointAt(index);
  }

  /**
   * The method `forEach`: calls the given function once for each code
   * point, in order of index, with two arguments, the code-point index (an
   * `int`) and the code point (a one-code-point `string`, as `[index]` gives
   * it). The function is called as any call is (see `FabricFunction.call()`),
   * so it must take two arguments, and an escape from it (such as `break`)
   * passes through. The string is walked once. The result is `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const func  = FabricFunction.mustBeFunctionArgument('forEach', 1, fn);
    const value = this.#value;
    let   index = 0;

    for (let at = 0; at < value.length; index++) {
      const size = FabricString.#isPairAt(value, at) ? 2 : 1;

      func.call([
        FabricInt.from(index),
        new FabricString(value.slice(at, at + size))
      ]);

      at += size;
    }

    return null;
  }

  /** @returns {FabricInt} The model method `get length`: the length. */
  ['_model_get length']() {
    return FabricInt.from(this.length);
  }

  /**
   * The method `map`: makes a string of the results of calling the given
   * function once for each code point, in order of index, with two
   * arguments, the code-point index (an `int`) and the code point (a
   * one-code-point `string`, as `[index]` gives it). Each result must be a
   * one-code-point `string` (a lone surrogate counting as one), which takes
   * its code point's place; `void` and anything else are errors. The
   * function is called as any call is (see `FabricFunction.call()`), and an
   * escape from it passes through. The string is walked once; where every
   * result is the code point it was called with, the result is this string,
   * not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricString} The string.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, if a
   *   result is not a one-code-point `string`, or by a call of it.
   */
  _model_map(fn) {
    const func    = FabricFunction.mustBeFunctionArgument('map', 1, fn);
    const value   = this.#value;
    const parts   = [];
    let   changed = false;
    let   index   = 0;

    for (let at = 0; at < value.length; index++) {
      const size   = FabricString.#isPairAt(value, at) ? 2 : 1;
      const point  = value.slice(at, at + size);
      const result =
        func.call([FabricInt.from(index), new FabricString(point)]);
      const text   = FabricString.#codePointResult(result);

      parts.push(text);
      changed ||= (text !== point);
      at += size;
    }

    return changed ? new FabricString(parts.join('')) : this;
  }

  /**
   * The method `indexOf`: the code-point index of the first occurrence of
   * the given string, or `void` if there is none.
   *
   * @param {BaseFabricValue} other The string to look for.
   * @returns {?FabricInt} The index, or `null` for `void`.
   */
  _model_indexOf(other) {
    const value  = this.#value;
    const search = FabricString.#searchOf('indexOf', other);

    for (let at = value.indexOf(search); at >= 0;
      at = value.indexOf(search, at + 1)) {
      if (FabricString.#isWholeMatch(value, at, search.length)) {
        return FabricInt.from(FabricString.#codePointsBefore(value, at));
      }
    }

    return null;
  }

  /**
   * The method `keys`: the code-point indices of this string, in order, as
   * an array of `int`s.
   *
   * @returns {FabricArray} The indices.
   */
  _model_keys() {
    const length  = this.length;
    const indices = [];

    for (let i = 0; i < length; i++) {
      indices.push(FabricInt.from(i));
    }

    return new FabricArray(indices);
  }

  /**
   * The method `lastIndexOf`: the code-point index of the last occurrence of
   * the given string, or `void` if there is none.
   *
   * @param {BaseFabricValue} other The string to look for.
   * @returns {?FabricInt} The index, or `null` for `void`.
   */
  _model_lastIndexOf(other) {
    const value  = this.#value;
    const search = FabricString.#searchOf('lastIndexOf', other);

    for (let at = value.lastIndexOf(search); at >= 0;
      at = (at === 0) ? -1 : value.lastIndexOf(search, at - 1)) {
      if (FabricString.#isWholeMatch(value, at, search.length)) {
        return FabricInt.from(FabricString.#codePointsBefore(value, at));
      }
    }

    return null;
  }

  /**
   * The method `startsWith`: whether this string starts with the given one,
   * by code point (so a search string never matches half of a surrogate
   * pair).
   *
   * @param {BaseFabricValue} other The string to look for.
   * @returns {FabricBoolean} The answer.
   */
  _model_startsWith(other) {
    const value  = this.#value;
    const search = FabricString.#searchOf('startsWith', other);

    return FabricBoolean.from(value.startsWith(search)
      && !FabricString.#splitsAt(value, search.length));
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
    return this.#codePointAt(this._prot_indexFromKey(key, this.length));
  }

  /**
   * Gets the code point at the given code-point index, as a string.
   *
   * @param {number} index The index, in `0 <= index < length`.
   * @returns {FabricString} The code point.
   */
  #codePointAt(index) {
    const value = this.#value;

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
   * Counts the code points before a code-unit index, in place: the index
   * itself when the string has no surrogates.
   *
   * @param {string} value The string.
   * @param {number} at The code-unit index, not inside a surrogate pair.
   * @returns {number} The count.
   */
  static #codePointsBefore(value, at) {
    if (!FabricString.#SURROGATE_REGEX.test(value)) {
      return at;
    }

    let result = 0;

    for (let i = 0; i < at; i++) {
      result++;

      if (FabricString.#isPairAt(value, i)) {
        i++;
      }
    }

    return result;
  }

  /**
   * Indicates whether a match found by code unit, at an index and of a
   * length, is a match by code point: it neither starts nor ends inside a
   * surrogate pair.
   *
   * @param {string} value The string searched.
   * @param {number} at The match's code-unit index.
   * @param {number} length The match's length, in code units.
   * @returns {boolean} `true` iff so.
   */
  static #isWholeMatch(value, at, length) {
    return !FabricString.#splitsAt(value, at)
      && !FabricString.#splitsAt(value, at + length);
  }

  /**
   * Gets the text of a result of the function given to `map`, which must be
   * a one-code-point `string`.
   *
   * @param {?BaseFabricValue} result The result, or `null` for `void`.
   * @returns {string} Its text, one code point.
   * @throws {FabrivalRuntimeError} Thrown if `result` is `void` or not a
   *   one-code-point `string`.
   */
  static #codePointResult(result) {
    const expected = 'a one-code-point `string`';

    if (result === null) {
      throw FabrivalRuntimeError.methodFunctionResult(
        'map', expected, '`void`');
    } else if (!(result instanceof FabricString)) {
      throw FabrivalRuntimeError.methodFunctionResult(
        'map', expected, `\`${result.typeName}\``);
    }

    const text = result.#value;
    const size = ((text.length === 2) && FabricString.#isPairAt(text, 0))
      ? 1
      : text.length;

    if (size !== 1) {
      throw FabrivalRuntimeError.methodFunctionResult(
        'map', expected, `a \`string\` of ${result.length} code points`);
    }

    return text;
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

  /**
   * Gets the search string of a search method's argument.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @returns {string} The string to look for.
   * @throws {FabrivalRuntimeError} Thrown if `arg` is not a `string`.
   */
  static #searchOf(name, arg) {
    if (!(arg instanceof FabricString)) {
      throw FabrivalRuntimeError.methodArgumentType(
        name, 1, 'string', arg.typeName);
    }

    return arg.#value;
  }

  /**
   * Indicates whether a code-unit index falls inside a surrogate pair,
   * between its two halves.
   *
   * @param {string} value The string.
   * @param {number} at The index.
   * @returns {boolean} `true` iff so.
   */
  static #splitsAt(value, at) {
    return (at > 0) && FabricString.#isPairAt(value, at - 1);
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
