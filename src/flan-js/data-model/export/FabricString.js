import { FlanArgError, FlanRuntimeError } from '@this/error';
import { MessageText } from '@this/text-syntax';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricInt } from '#x/FabricInt';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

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
      throw FlanArgError.mustBe('value', 'string');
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
    const value = this.#value;
    let   index = 0;

    for (let at = 0; at < value.length; index++) {
      const size = FabricString.#isPairAt(value, at) ? 2 : 1;

      call([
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
   * function once for each code point, in order of index, with two arguments,
   * the code-point index (an `int`) and the code point (a one-code-point
   * `string`, as `[index]` gives it). Each result must be a one-code-point
   * `string` (a lone surrogate counting as one), which takes its code point's
   * place; `void` and anything else are errors. The function is called as any
   * call is (see `FabricObject.callerForArg()`), and an escape from it passes
   * through. The string is walked once; where every result is the code point it
   * was called with, the result is this string, not a copy. Results which
   * would make a string longer than a string may be are an error, as soon as
   * the results so far would.
   *
   * We join the results a stretch at a time, so that what is held as the
   * string is made is its text and the results of one stretch, not an entry
   * per code point: an array of one entry per code point would be held to the
   * engine's bound on an array's length, short of the bound on strings (on
   * Node 26.15.0, an array cannot be made longer than 2^27 elements, where a
   * string can hold about 2^29 code units).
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
    const value   = this.#value;
    const stretch = FabricString.#MAP_STRETCH_LENGTH;
    const pieces  = [];
    let   texts   = [];
    let   length  = 0;
    let   changed = false;
    let   index   = 0;

    for (let at = 0; at < value.length; index++) {
      const size   = FabricString.#isPairAt(value, at) ? 2 : 1;
      const point  = value.slice(at, at + size);
      const result =
        call([FabricInt.from(index), new FabricString(point)]);
      const text   = FabricString.#codePointResult(result);

      length += text.length;

      if (length > max) {
        // Past the bound on strings, which the engine would reach first.
        throw FlanRuntimeError.textTooLong(max);
      }

      texts.push(text);
      changed ||= (text !== point);
      at += size;

      if (texts.length === stretch) {
        pieces.push(texts.join(''));
        texts = [];
      }
    }

    if (!changed) {
      return this;
    }

    pieces.push(texts.join(''));

    return new FabricString(pieces.join(''));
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
    return this.#endsWith(FabricString.#searchOf('endsWithSeq', seq));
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
    return this.#locateLast(FabricString.#searchOf('locateLastSeq', seq),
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
    return this.#locate(FabricString.#searchOf('locateSeq', seq), keywords);
  }

  /**
   * The method `split`: the substrings of this string between the
   * occurrences of the given separator, in order, as an array of `string`s,
   * as JS's `String.prototype.split()` makes them: empty pieces are kept
   * (between adjacent separators, and before a leading or after a trailing
   * one), and with no occurrence the result is this string alone. An
   * occurrence counts only whole code points, so a separator never matches
   * half of a surrogate pair. An empty separator splits this string into its
   * code points (a lone surrogate counting as one), so the empty string
   * splits into no pieces at all. The string is walked once; where nothing
   * is split off, the one piece is this string, not a copy.
   *
   * @param {BaseFabricValue} separator The separator, a `string`.
   * @returns {FabricArray} The pieces.
   * @throws {FlanRuntimeError} Thrown if `separator` is not a `string`.
   */
  _model_split(separator) {
    const sep   = FabricString.#searchOf('split', separator);
    const value = this.#value;
    const parts = [];

    if (sep === '') {
      for (let at = 0; at < value.length; ) {
        const size = FabricString.#isPairAt(value, at) ? 2 : 1;

        parts.push(new FabricString(value.slice(at, at + size)));
        at += size;
      }

      return new FabricArray(parts);
    }

    let start = 0;
    let at    = value.indexOf(sep);

    while (at >= 0) {
      if (FabricString.#isWholeMatch(value, at, sep.length)) {
        parts.push(new FabricString(value.slice(start, at)));
        start = at + sep.length;
        at    = value.indexOf(sep, start);
      } else {
        at = value.indexOf(sep, at + 1);
      }
    }

    parts.push((start === 0) ? this : new FabricString(value.slice(start)));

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
    return this.#startsWith(FabricString.#searchOf('startsWithSeq', seq));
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
    const index = this._prot_getIndexElseNull(key, this.length);

    return (index === null) ? null : this.#codePointAt(index);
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
   * points, each a one-code-point `string`, as `[i]` and `forEach` give them (a
   * lone surrogate is one), or as the `symbol` whose string it is. Any other
   * target is no answer.
   *
   * @param {BaseFabricValue} cls The target.
   * @returns {?BaseFabricValue} The converted value, or `null` (`void`) for
   *   no answer.
   * @throws {FlanRuntimeError} Thrown if the target is the class of `symbol`
   *   but this string is longer than a symbol's may be.
   */
  ['_model_op as'](cls) {
    switch (BaseFabricValue.typeNameOfClassElseNull(cls)) {
      case 'array':  return this.#asArray();
      case 'symbol': return new FabricSymbol(this.#value);
      default:       return null;
    }
  }

  /**
   * Converts this string to an `array` of its code points, for `op as`.
   *
   * @returns {FabricArray} The `array`.
   */
  #asArray() {
    const value    = this.#value;
    const elements = [];

    for (let at = 0; at < value.length;) {
      const size = FabricString.#isPairAt(value, at) ? 2 : 1;

      elements.push(new FabricString(value.slice(at, at + size)));
      at += size;
    }

    return new FabricArray(elements);
  }

  /**
   * Makes a slice of this string, for `op [..]` and `op [..!]`: its code
   * points from one index to another, never splitting a surrogate pair.
   *
   * @param {string} name The method's name.
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue} end The end, or `null` for none.
   * @returns {FabricString} The slice.
   */
  #sliced(name, start, end) {
    const value        = this.#value;
    const length       = this.length;
    const { from, to } = this._prot_sliceRange(name, start, end, length);

    if ((from === 0) && (to === length)) {
      return this;
    } else if (!FabricString.#SURROGATE_REGEX.test(value)) {
      return new FabricString(value.slice(from, to));
    }

    // Walk to the start, then on to the end, in code points.
    const unitFrom = FabricString.#unitsBefore(value, from);
    let   unitTo   = unitFrom;

    for (let i = from; i < to; i++) {
      unitTo += FabricString.#isPairAt(value, unitTo) ? 2 : 1;
    }

    return new FabricString(value.slice(unitFrom, unitTo));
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

  /**
   * Indicates whether this string ends with the given text, by code point.
   *
   * @param {string} search The text.
   * @returns {FabricBoolean} The answer.
   */
  #endsWith(search) {
    const value = this.#value;
    const at    = value.length - search.length;

    return FabricBoolean.from(value.endsWith(search)
      && !FabricString.#splitsAt(value, at));
  }

  /**
   * Finds the first whole-code-point occurrence of the given text at or after
   * the keyword argument `from`.
   *
   * @param {string} search The text.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The code-point index, or `null` for `void`.
   */
  #locate(search, keywords) {
    const value = this.#value;
    const from  = this._prot_searchFrom(keywords, this.length, 0);
    const start = FabricString.#unitsBefore(value, from);

    for (let at = value.indexOf(search, start); at >= 0;
      at = value.indexOf(search, at + 1)) {
      if (FabricString.#isWholeMatch(value, at, search.length)) {
        return FabricInt.from(FabricString.#codePointsBefore(value, at));
      }
    }

    return null;
  }

  /**
   * Finds the last whole-code-point occurrence of the given text starting at
   * or before the keyword argument `from`.
   *
   * @param {string} search The text.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The code-point index, or `null` for `void`.
   */
  #locateLast(search, keywords) {
    const value  = this.#value;
    const length = this.length;
    const from   = this._prot_searchFrom(keywords, length, length);
    const start  = FabricString.#unitsBefore(value, from);

    for (let at = value.lastIndexOf(search, start); at >= 0;
      at = (at === 0) ? -1 : value.lastIndexOf(search, at - 1)) {
      if (FabricString.#isWholeMatch(value, at, search.length)) {
        return FabricInt.from(FabricString.#codePointsBefore(value, at));
      }
    }

    return null;
  }

  /**
   * Indicates whether this string starts with the given text, by code point.
   *
   * @param {string} search The text.
   * @returns {FabricBoolean} The answer.
   */
  #startsWith(search) {
    const value = this.#value;

    return FabricBoolean.from(value.startsWith(search)
      && !FabricString.#splitsAt(value, search.length));
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'string';

  /**
   * @type {number} How many results `map` joins into one piece of its
   * string (see {@link #_model_map}).
   */
  static #MAP_STRETCH_LENGTH = 2 ** 16;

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
   * Gets the text of a search method's item argument, which must be a
   * one-code-point `string` (a lone surrogate counting as one).
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @returns {string} Its text, one code point.
   * @throws {FlanRuntimeError} Thrown if `arg` is not a one-code-point
   *   `string`.
   */
  static #itemOf(name, arg) {
    if (!(arg instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        name, 1, 'String', arg.className);
    }

    const text = arg.#value;
    const size = ((text.length === 2) && FabricString.#isPairAt(text, 0))
      ? 1
      : text.length;

    if (size !== 1) {
      throw FlanRuntimeError.methodArgValue(
        name, 1, 'a one-code-point `string`',
        `a \`string\` of ${arg.length} code points`);
    }

    return text;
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

    const text = result.#value;
    const size = ((text.length === 2) && FabricString.#isPairAt(text, 0))
      ? 1
      : text.length;

    if (size !== 1) {
      throw FlanRuntimeError.methodFunctionResult(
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
   * @throws {FlanRuntimeError} Thrown if `arg` is not a `string`.
   */
  static #searchOf(name, arg) {
    if (!(arg instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        name, 1, 'String', arg.className);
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

  /**
   * Gets the code-unit index of a code-point index, in place: the index
   * itself when the string has no surrogates.
   *
   * @param {string} value The string.
   * @param {number} index The code-point index, in `0 <= index <= length`.
   * @returns {number} The code-unit index.
   */
  static #unitsBefore(value, index) {
    if (!FabricString.#SURROGATE_REGEX.test(value)) {
      return index;
    }

    let at = 0;

    for (let i = 0; i < index; i++) {
      at += FabricString.#isPairAt(value, at) ? 2 : 1;
    }

    return at;
  }

  static {
    this._prot_register();
    this._prot_optArgs('op [..]', 1);
    this._prot_optArgs('op [..!]', 1);
    this._prot_keywordArgs('locate', ['from']);
    this._prot_keywordArgs('locateLast', ['from']);
    this._prot_keywordArgs('locateLastSeq', ['from']);
    this._prot_keywordArgs('locateSeq', ['from']);
    Object.freeze(this);
  }
}
