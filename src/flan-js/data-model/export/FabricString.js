import {
  FlanArgError, FlanInternalError, FlanRuntimeError
} from '@this/error';
import { FlanText, MessageText, TextBuilder } from '@this/text-syntax';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

import { SliceSharing } from '#p/SliceSharing';
import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricChar } from '#x/FabricChar';
import { FabricInt } from '#x/FabricInt';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `string`: a sequence of Unicode code points, any
 * surrogate among them. Length and indexing are by code point.
 *
 * An instance is made with a JS string, in the form which `FlanText` defines.
 * In nearly every one, each code unit is a code point, and the methods work on
 * the JS string as it is. One with a surrogate in it, be it half of a pair or
 * not, is turned into an array of its code points when a method first needs
 * them, and is held as that from then on. So a string is held in one way at a
 * time, and nothing which is found out about it is kept beside it, but for
 * whether it has been looked at.
 */
export class FabricString extends BaseFabricValue {
  /**
   * @type {string|Uint32Array} The text, in the form `FlanText` defines, or its
   * code points. An array may be part of a larger `ArrayBuffer` (see
   * {@link #part}).
   */
  #held;

  /**
   * @type {boolean} Whether {@link #held} is as {@link #units} gives it, and so
   * is a JS string only if there is no surrogate in it.
   */
  #isSettled = false;

  /**
   * Constructs an instance.
   *
   * @param {string} value The text, in the form `FlanText` defines. (For a JS
   *   string from outside, that is `FlanText.fromUtf16()` of it, which differs
   *   only where it has unpaired surrogates.)
   */
  constructor(value) {
    super();

    if (typeof value !== 'string') {
      throw FlanArgError.mustBe('value', 'string');
    }

    this.#held = value;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} The display width, in columns: the cells the string
   * occupies on one line, as {@link TextWidth.of} measures it.
   */
  get displayWidth() {
    return TextWidth.of(this.text);
  }

  /**
   * @returns {number} The length, in code points. This alone counts them in the
   * JS string, since an array of them takes several times the room, and what
   * asks for a length may well index nothing.
   */
  get length() {
    if (!this.#isSettled) {
      const held = /** @type {string} */ (this.#held);

      if (FabricString.#SURROGATE_REGEX.test(held)) {
        return FlanText.lengthOf(held);
      }

      this.#isSettled = true;
    }

    return this.#held.length;
  }

  /** @returns {number} The length, in code points (same as `length`). */
  get size() {
    return this.length;
  }

  /**
   * @returns {string} The text: what code which makes text of this string's
   * takes, and joins with `FlanText` or `TextBuilder`.
   */
  get text() {
    const held = this.#held;

    return (typeof held === 'string') ? held : FlanText.ofPoints(held);
  }

  /**
   * @returns {string} The value as a JS string, for a host. A string with a
   * split surrogate pair has none, and what might be given one checks for it
   * first, with an error of its own (see `FlanText.hasSplitPair()`).
   * @throws {FlanInternalError} Thrown if the string has none.
   */
  get value() {
    const result = FlanText.toUtf16ElseNull(this.text);

    if (result === null) {
      throw FlanInternalError.splitSurrogatePair();
    }

    return result;
  }

  /** @override */
  _impl_equals(other) {
    const that   = /** @type {FabricString} */ (other);
    const held   = this.#held;
    const theirs = that.#held;

    if ((typeof held === 'string') && (typeof theirs === 'string')) {
      return held === theirs;
    }

    const units  = this.#units;
    const wanted = that.#units;

    return (units.length === wanted.length)
      && FabricString.#hasAt(units, wanted, 0);
  }

  /**
   * Order by code point, a surrogate counting as itself: the order record keys
   * are kept in.
   *
   * @override
   */
  _impl_compare(other) {
    const { text } = /** @type {FabricString} */ (other);

    return FlanText.compare(this.text, text);
  }

  /**
   * @returns {FabricInt} The model method `get displayWidth`: the display
   * width in columns.
   */
  ['_model_get displayWidth']() {
    return FabricInt.from(this.displayWidth);
  }

  /**
   * The method `append`: makes a string of this one's code points followed by
   * the given ones. It takes any number of arguments, none included (see
   * `BaseFabricValue._prot_variadic()`).
   *
   * @param {...BaseFabricValue} items The code points, each a one-code-point
   *   `string`.
   * @returns {FabricString} The string.
   * @throws {FlanRuntimeError} Thrown if an argument is not a one-code-point
   *   `string`, or if the result would be longer than a string may be.
   */
  _model_append(...items) {
    return this.#joined(
      items.map((item, i) => FabricString.#itemOf('append', item, i + 1)));
  }

  /**
   * The method `concat`: makes a string of this one's code points followed by
   * those of each argument, in order. It takes any number of arguments, none
   * included (see `BaseFabricValue._prot_variadic()`), each a `string`; it
   * converts no other value.
   *
   * @param {...BaseFabricValue} strings The strings to follow this one.
   * @returns {FabricString} The string.
   * @throws {FlanRuntimeError} Thrown if an argument is not a `string`, or if
   *   the result would be longer than a string may be.
   */
  _model_concat(...strings) {
    return this.#joined(
      strings.map((string, i) => FabricString.#seqOf('concat', string, i + 1)));
  }

  /**
   * The method `forEach`: calls the given function once for each code point, in
   * order of index, with two arguments, the code-point index (an `int`) and the
   * code point (a one-code-point `string`, as `[index]` gives it). The function
   * is called as any call is (see `FabricObject.callerForArg()`), so it must
   * take two arguments, and an escape from it (such as `break`) passes through.
   * The string is walked once. The result is `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const call  = FabricObject.callerForArg('forEach', 1, fn);
    const units = this.#units;

    for (let i = 0; i < units.length; i++) {
      call([FabricInt.from(i), FabricString.#pointAt(units, i)]);
    }

    return null;
  }

  /** @returns {FabricInt} The model method `get length`: the length. */
  ['_model_get length']() {
    return FabricInt.from(this.length);
  }

  /**
   * The method `map`: makes a string of the results of calling the given
   * function once for each code point, in order of index, with two arguments,
   * the code-point index (an `int`) and the code point (a one-code-point
   * `string`, as `[index]` gives it). Each result must be a one-code-point
   * `string` (an unpaired surrogate counting as one), which takes its code
   * point's place; `void` and anything else are errors. The function is called
   * as any call is (see `FabricObject.callerForArg()`), and an escape from it
   * passes through. The string is walked once; where every result is the code
   * point it was called with, the result is this string, not a copy. Results
   * which would make a string longer than a string may be are an error, as soon
   * as the results so far would.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricString} The string.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, if a
   *   result is not a one-code-point `string`, if the string would be longer
   *   than a string may be, or by a call of it.
   */
  _model_map(fn) {
    const call    = FabricObject.callerForArg('map', 1, fn);
    const max     = StringUtil.MAX_LENGTH;
    const units   = this.#units;
    const builder = new TextBuilder();
    let   changed = false;

    for (let i = 0; i < units.length; i++) {
      const point  = FabricString.#pointAt(units, i);
      const result = call([FabricInt.from(i), point]);
      const text   = FabricString.#codePointResult(result);

      builder.add(text);

      if (builder.length > max) {
        // Past the bound on strings, which the engine would reach first.
        throw FlanRuntimeError.textTooLong(max);
      }

      changed ||= (text !== point.text);
    }

    return changed ? new FabricString(builder.text) : this;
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
   * The method `endsWith`: whether this string's last code point is the
   * given one-code-point string.
   *
   * @param {BaseFabricValue} item The code point, a one-code-point `string`.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `item` is not a one-code-point
   *   `string`.
   */
  _model_endsWith(item) {
    return this.#endsWith(FabricString.#itemOf('endsWith', item));
  }

  /**
   * The method `endsWithSeq`: whether this string ends with the given one,
   * by code point (so a search string never matches half of a surrogate
   * pair). Every string ends with the empty string.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`.
   */
  _model_endsWithSeq(seq) {
    return this.#endsWith(FabricString.#seqOf('endsWithSeq', seq));
  }

  /**
   * The method `locate`: the code-point index of the first occurrence of the
   * given code point at or after the keyword argument `from` (see
   * `BaseFabricValue._prot_searchFrom()`; default `0`), or `void` if there
   * is none.
   *
   * @param {BaseFabricValue} item The code point, a one-code-point `string`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `item` is not a one-code-point
   *   `string`, or `from` is not an `int`.
   */
  _model_locate(item, keywords = null) {
    return this.#locate(FabricString.#itemOf('locate', item), keywords);
  }

  /**
   * The method `locateLast`: the code-point index of the last occurrence of
   * the given code point at or before the keyword argument `from` (default
   * the length), or `void` if there is none.
   *
   * @param {BaseFabricValue} item The code point, a one-code-point `string`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `item` is not a one-code-point
   *   `string`, or `from` is not an `int`.
   */
  _model_locateLast(item, keywords = null) {
    return this.#locateLast(FabricString.#itemOf('locateLast', item),
      keywords);
  }

  /**
   * The method `locateLastSeq`: the code-point index of the last occurrence
   * of the given string starting at or before the keyword argument `from`
   * (default the length), or `void` if there is none. The empty string
   * occurs at `from`.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`, or
   *   `from` is not an `int`.
   */
  _model_locateLastSeq(seq, keywords = null) {
    return this.#locateLast(FabricString.#seqOf('locateLastSeq', seq),
      keywords);
  }

  /**
   * The method `locateSeq`: the code-point index of the first occurrence of
   * the given string starting at or after the keyword argument `from`
   * (default `0`), or `void` if there is none. The empty string occurs at
   * `from`.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`, or
   *   `from` is not an `int`.
   */
  _model_locateSeq(seq, keywords = null) {
    return this.#locate(FabricString.#seqOf('locateSeq', seq), keywords);
  }

  /**
   * The method `split`: the substrings of this string between the
   * occurrences of the given separator, in order, as an array of `string`s,
   * as JS's `String.prototype.split()` makes them: empty pieces are kept
   * (between adjacent separators, and before a leading or after a trailing
   * one), and with no occurrence the result is this string alone. An
   * occurrence counts only whole code points, so a separator never matches
   * half of a surrogate pair. An empty separator splits this string into its
   * code points (an unpaired surrogate counting as one), so the empty string
   * splits into no pieces at all. The string is walked once; where nothing
   * is split off, the one piece is this string, not a copy.
   *
   * @param {BaseFabricValue} separator The separator, a `string`.
   * @returns {FabricArray} The pieces.
   * @throws {FlanRuntimeError} Thrown if `separator` is not a `string`.
   */
  _model_split(separator) {
    const sep    = FabricString.#seqOf('split', separator);
    const length = sep.length;
    const parts  = [];

    if (length === 0) {
      return this.#asArray();
    }

    let start = 0;

    for (let at = this.#indexOf(sep, 0); at >= 0;
      at = this.#indexOf(sep, start)) {
      parts.push(this.#part(start, at));
      start = at + length;
    }

    parts.push((start === 0) ? this : this.#part(start, this.length));

    return new FabricArray(parts);
  }

  /**
   * The method `startsWith`: whether this string's first code point is the
   * given one-code-point string.
   *
   * @param {BaseFabricValue} item The code point, a one-code-point `string`.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `item` is not a one-code-point
   *   `string`.
   */
  _model_startsWith(item) {
    return this.#startsWith(FabricString.#itemOf('startsWith', item));
  }

  /**
   * The method `startsWithSeq`: whether this string starts with the given
   * one, by code point (so a search string never matches half of a
   * surrogate pair). Every string starts with the empty string.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`.
   */
  _model_startsWithSeq(seq) {
    return this.#startsWith(FabricString.#seqOf('startsWithSeq', seq));
  }

  /** @returns {FabricInt} The model method `get size`: the size. */
  ['_model_get size']() {
    return FabricInt.from(this.length);
  }

  /**
   * The method `op []`, which a bracket form (`x[k]`) calls: the code point
   * at the given code-point index, as a string, or `void` if the index is
   * out of range (negative included).
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {?FabricString} The code point, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `key` is not an `int`.
   */
  ['_model_op []'](key) {
    const units = this.#units;
    const index = this._prot_getIndexElseNull(key, units.length);

    return (index === null) ? null : FabricString.#pointAt(units, index);
  }

  /**
   * The model method `op [..]`, which the slice form `[<start>..<end>]`
   * calls: the string of the code points of the indexes from `start`
   * through `end`, both included, or from `start` to the end with no `end`.
   * See `BaseFabricValue._prot_sliceRange()` for the bounds and their
   * clamping; a slice of the whole value is the value itself.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricString} The slice.
   */
  ['_model_op [..]'](start, end = null) {
    return this.#sliced('op [..]', start, end);
  }

  /**
   * The model method `op [..!]`, which the slice form `[<start>..!<end>]`
   * calls: the string of the code points of the indexes from `start`
   * up to but not including `end`, or from `start` to the end with no `end`.
   * As `op [..]` otherwise.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricString} The slice.
   */
  ['_model_op [..!]'](start, end = null) {
    return this.#sliced('op [..!]', start, end);
  }

  /**
   * The method `op as`, a string's side of the coercion protocol (see the
   * intrinsics object's `infix as`): the string as an `array` of its code
   * points, each a one-code-point `string`, as `[i]` and `forEach` give them
   * (an unpaired surrogate is one), as the `char` which is the whole of it, or
   * as the `symbol` whose string it is. Any other target is no answer.
   *
   * @param {BaseFabricValue} cls The target.
   * @returns {?BaseFabricValue} The converted value, or `null` (`void`) for
   *   no answer.
   * @throws {FlanRuntimeError} Thrown if the target is the class of `char`
   *   but this string is not one code point, or if it is that of `symbol` but
   *   this string is longer than a symbol's may be.
   */
  ['_model_op as'](cls) {
    switch (BaseFabricValue.typeNameOfClassElseNull(cls)) {
      case 'array':  return this.#asArray();
      case 'char':   return FabricChar.forAs(this, this.text);
      case 'symbol': return new FabricSymbol(this.text);
      default:       return null;
    }
  }

  /**
   * Gets the array of this string's code points, each a one-code-point
   * `string`.
   *
   * @returns {FabricArray} The array.
   */
  #asArray() {
    const units    = this.#units;
    const elements = [];

    for (let i = 0; i < units.length; i++) {
      elements.push(FabricString.#pointAt(units, i));
    }

    return new FabricArray(elements);
  }

  /**
   * Indicates whether this string ends with another.
   *
   * @param {FabricString} seq The other.
   * @returns {FabricBoolean} The answer.
   */
  #endsWith(seq) {
    const units  = this.#units;
    const wanted = seq.#units;

    return FabricBoolean.from(
      FabricString.#hasAt(units, wanted, units.length - wanted.length));
  }

  /**
   * Finds the first occurrence of another string at or after an index.
   *
   * @param {FabricString} seq The other.
   * @param {number} from The index, from `0` through the length.
   * @returns {number} The index, or `-1` if there is none.
   */
  #indexOf(seq, from) {
    const units = this.#units;

    if (typeof units === 'string') {
      return units.indexOf(seq.text, from);
    }

    const wanted = seq.#units;
    const last   = units.length - wanted.length;

    for (let at = from; at <= last; at++) {
      if (FabricString.#hasAt(units, wanted, at)) {
        return at;
      }
    }

    return -1;
  }

  /**
   * Makes a string of this one followed by others.
   *
   * @param {Array<FabricString>} strings The others, in order.
   * @returns {FabricString} The string, which is this one if there are none.
   * @throws {FlanRuntimeError} Thrown if it would be longer than a string may
   *   be.
   */
  #joined(strings) {
    if (strings.length === 0) {
      return this;
    }

    const max    = StringUtil.MAX_LENGTH;
    const texts  = [this.text, ...strings.map((string) => string.text)];
    let   length = 0;

    for (const text of texts) {
      length += text.length;
    }

    if (length > max) {
      // Past the bound on strings, which the engine would reach first.
      throw FlanRuntimeError.textTooLong(max);
    }

    const builder = new TextBuilder();

    for (const text of texts) {
      builder.add(text);
    }

    return new FabricString(builder.text);
  }

  /**
   * Finds the last occurrence of another string at or before an index.
   *
   * @param {FabricString} seq The other.
   * @param {number} from The index, from `0` through the length.
   * @returns {number} The index, or `-1` if there is none.
   */
  #lastIndexOf(seq, from) {
    const units = this.#units;

    if (typeof units === 'string') {
      return units.lastIndexOf(seq.text, from);
    }

    const wanted = seq.#units;
    let   at     = Math.min(from, units.length - wanted.length);

    while ((at >= 0) && !FabricString.#hasAt(units, wanted, at)) {
      at--;
    }

    return Math.max(at, -1);
  }

  /**
   * Finds the first occurrence of another string at or after the keyword
   * argument `from`.
   *
   * @param {FabricString} seq The other.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   */
  #locate(seq, keywords) {
    const from = this._prot_searchFrom(keywords, this.#units.length, 0);
    const at   = this.#indexOf(seq, from);

    return (at === -1) ? null : FabricInt.from(at);
  }

  /**
   * Finds the last occurrence of another string starting at or before the
   * keyword argument `from`.
   *
   * @param {FabricString} seq The other.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   */
  #locateLast(seq, keywords) {
    const length = this.#units.length;
    const from   = this._prot_searchFrom(keywords, length, length);
    const at     = this.#lastIndexOf(seq, from);

    return (at === -1) ? null : FabricInt.from(at);
  }

  /**
   * Gets the string of this one's code points from one index to another. A part
   * of a JS string is for the engine to share or not. A part of an array of
   * code points shares its storage where {@link SliceSharing} says so, and
   * otherwise is made as a JS string.
   *
   * @param {number} from The index to start at.
   * @param {number} to The index to stop before.
   * @returns {FabricString} The string.
   */
  #part(from, to) {
    const units = this.#units;

    if (typeof units === 'string') {
      return FabricString.#ofUnits(units.slice(from, to));
    }

    const part   = units.subarray(from, to);
    const stored = units.buffer.byteLength / units.BYTES_PER_ELEMENT;

    return SliceSharing.isShared(part.length, stored)
      ? FabricString.#ofUnits(part)
      : new FabricString(FlanText.ofPoints(part));
  }

  /**
   * Makes a slice of this string, for `op [..]` and `op [..!]`: its code
   * points from one index to another.
   *
   * @param {string} name The method's name.
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue} end The end, or `null` for none.
   * @returns {FabricString} The slice.
   */
  #sliced(name, start, end) {
    const length       = this.#units.length;
    const { from, to } = this._prot_sliceRange(name, start, end, length);

    return ((from === 0) && (to === length)) ? this : this.#part(from, to);
  }

  /**
   * Indicates whether this string starts with another.
   *
   * @param {FabricString} seq The other.
   * @returns {FabricBoolean} The answer.
   */
  #startsWith(seq) {
    return FabricBoolean.from(
      FabricString.#hasAt(this.#units, seq.#units, 0));
  }

  /**
   * @returns {string|Uint32Array} The code points, for what goes by index: the
   * JS string which this instance is held as, if there is no surrogate in it,
   * since each code unit is then a code point; or an array of them, which it is
   * held as from then on.
   */
  get #units() {
    if (!this.#isSettled) {
      const held = /** @type {string} */ (this.#held);

      if (FabricString.#SURROGATE_REGEX.test(held)) {
        this.#held = FlanText.pointsOf(held);
      }

      this.#isSettled = true;
    }

    return this.#held;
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
   * @param {string|FabricString} value The value, a JS string being as the
   *   constructor takes it.
   * @returns {FabricString} The corresponding instance.
   * @throws {FlanArgError} Thrown if `value` is neither.
   */
  static from(value) {
    if (value instanceof FabricString) {
      return value;
    } else if (typeof value === 'string') {
      return new FabricString(value);
    }

    throw FlanArgError.mustBeOneOf('value', ['string', 'FabricString']);
  }

  /**
   * Indicates whether some code points occur at an index among others.
   *
   * @param {string|Uint32Array} units The others, as {@link #units} gives them.
   * @param {string|Uint32Array} wanted The code points to look for, likewise.
   * @param {number} at The index, which may be out of range.
   * @returns {boolean} `true` iff so.
   */
  static #hasAt(units, wanted, at) {
    if ((typeof units === 'string') && (typeof wanted === 'string')) {
      return (at >= 0) && units.startsWith(wanted, at);
    } else if ((at < 0) || ((at + wanted.length) > units.length)) {
      return false;
    }

    for (let i = 0; i < wanted.length; i++) {
      if (FabricString.#codeAt(units, at + i)
          !== FabricString.#codeAt(wanted, i)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Gets a method's item argument, which must be a one-code-point `string` (an
   * unpaired surrogate counting as one).
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @param {number} [index] The argument's position, 1-based, for an error.
   * @returns {FabricString} The argument.
   * @throws {FlanRuntimeError} Thrown if `arg` is not a one-code-point
   *   `string`.
   */
  static #itemOf(name, arg, index = 1) {
    const item = FabricString.#seqOf(name, arg, index);

    if (item.length !== 1) {
      throw FlanRuntimeError.methodArgValue(
        name, index, 'a one-code-point `string`',
        `a \`string\` of ${item.length} code points`);
    }

    return item;
  }

  /**
   * Gets the text of a result of the function given to `map`, which must be
   * a one-code-point `string`.
   *
   * @param {?BaseFabricValue} result The result, or `null` for `void`.
   * @returns {string} Its text, one code point.
   * @throws {FlanRuntimeError} Thrown if `result` is `void` or not a
   *   one-code-point `string`.
   */
  static #codePointResult(result) {
    const expected = 'a one-code-point `string`';

    if (result === null) {
      throw FlanRuntimeError.methodFunctionResult(
        'map', expected, '`void`');
    } else if (!(result instanceof FabricString)) {
      throw FlanRuntimeError.methodFunctionResult(
        'map', expected,
        `a value of class \`${MessageText.contentOf(result.className)}\``);
    }

    if (result.length !== 1) {
      throw FlanRuntimeError.methodFunctionResult(
        'map', expected, `a \`string\` of ${result.length} code points`);
    }

    return result.text;
  }

  /**
   * Gets the code point at an index, as a number.
   *
   * @param {string|Uint32Array} units The code points, as {@link #units} gives
   *   them.
   * @param {number} index The index.
   * @returns {number} The code point.
   */
  static #codeAt(units, index) {
    return (typeof units === 'string') ? units.charCodeAt(index) : units[index];
  }

  /**
   * Makes an instance of code points which are held as {@link #units} gives
   * them.
   *
   * @param {string|Uint32Array} units The code points.
   * @returns {FabricString} The instance.
   */
  static #ofUnits(units) {
    const result = new FabricString('');

    result.#held      = units;
    result.#isSettled = true;

    return result;
  }

  /**
   * Gets the code point at an index, as a string.
   *
   * @param {string|Uint32Array} units The code points, as {@link #units} gives
   *   them.
   * @param {number} index The index.
   * @returns {FabricString} The string.
   */
  static #pointAt(units, index) {
    return new FabricString((typeof units === 'string')
      ? units[index]
      : String.fromCodePoint(units[index]));
  }

  /**
   * Gets a method's sequence argument, which must be a `string`.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @param {number} [index] The argument's position, 1-based, for an error.
   * @returns {FabricString} The argument.
   * @throws {FlanRuntimeError} Thrown if `arg` is not a `string`.
   */
  static #seqOf(name, arg, index = 1) {
    if (!(arg instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        name, index, 'String', arg.className);
    }

    return arg;
  }

  static {
    this._prot_register();
    this._prot_variadic('append');
    this._prot_variadic('concat');
    this._prot_optArgs('op [..]', 1);
    this._prot_optArgs('op [..!]', 1);
    this._prot_keywordArgs('locate', ['from']);
    this._prot_keywordArgs('locateLast', ['from']);
    this._prot_keywordArgs('locateLastSeq', ['from']);
    this._prot_keywordArgs('locateSeq', ['from']);
    Object.freeze(this);
  }
}
