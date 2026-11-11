import { FabrivalRuntimeError } from '@this/error';

import { StackOverflow } from '#x/StackOverflow';

/** Utilities for plain JS strings. */
export class StringUtil {
  //
  // Static members
  //

  /**
   * @type {Map<string, string>} The escapes with forms of their own, by the
   * character they stand for.
   */
  static #ESCAPES = new Map([
    ['"', '\\"'], ['\\', '\\\\'], ['\n', '\\n'], ['\r', '\\r'],
    ['\t', '\\t'], ['\x1b', '\\e']
  ]);

  /**
   * @type {RegExp} Matcher for each character that {@link #escapeContent}
   * might escape: a quote, a backslash, a control character, or an unpaired
   * surrogate (which, under the `u` flag, is a character of its own and
   * category `Cs`; a paired one is part of its code point). Category `Cc`
   * also covers the C1 controls, `U+0080` through `U+009F`, which are
   * written as themselves.
   */
  static #NEEDS_ESCAPE = /["\\\p{Cc}\p{Cs}]/u;

  /**
   * @type {RegExp} {@link #NEEDS_ESCAPE}, global, for replacing every match.
   */
  static #NEEDS_ESCAPE_ALL = new RegExp(StringUtil.#NEEDS_ESCAPE, 'gu');

  /**
   * @type {number} The value of {@link #MAX_LENGTH}, which a unit test may
   * lower (see {@link #_testing_withMaxLength}).
   */
  static #maxLength = 2 ** 29 - 24;

  /**
   * @type {number} The length of the slices a long string is escaped in by
   * {@link #escapeSlices}.
   */
  static #SLICE_LENGTH = 2 ** 20;

  /**
   * @returns {number} The most UTF-16 code units a string can hold in this
   * implementation: 2^29 - 24 (536,870,888), the bound of V8, the engine of
   * Node and of Chromium, which is lower than those of the other major
   * engines. Not a rule of the data model. Whatever makes a string from
   * input or for output checks against this first, and refuses with an
   * error of its own a string that would be longer, before making it; see
   * also {@link #attempt}. (A getter only so that a unit test can lower the
   * limit in effect, as no test can make strings this long.)
   */
  static get MAX_LENGTH() {
    return StringUtil.#maxLength;
  }

  /**
   * Makes a string by an operation (a concatenation or a join) whose result's
   * length has been checked against {@link #MAX_LENGTH}, refusing the result
   * as the given error if the engine refuses it after all, as an engine whose
   * bound is lower than the limit would: the engine's refusal is a
   * `RangeError`, which is turned into the error, and anything else thrown
   * is rethrown. The operation must be one that runs no code of its own,
   * so that the only `RangeError` it can throw, besides the engine's stack
   * overflow (which it can throw if a caller leaves it too little of the
   * stack, and which is rethrown as it is; see `StackOverflow`), is the
   * engine's refusal.
   *
   * @param {() => string} operation The operation.
   * @param {() => Error} makeError Makes the error for a refusal.
   * @returns {string} The string.
   */
  static attempt(operation, makeError) {
    try {
      return operation();
    } catch (e) {
      if ((e instanceof RangeError) && !StackOverflow.isOverflow(e)) {
        throw makeError();
      }
      throw e;
    }
  }

  /**
   * Compares two strings by Unicode code point, which is (for example) the
   * order record keys are written in. (JS's default comparison is by UTF-16
   * code unit, which differs for astral characters.)
   *
   * @param {string} a The first string.
   * @param {string} b The second string.
   * @returns {number} Negative, zero, or positive, in the usual way.
   */
  static compareStrings(a, b) {
    let i = 0;
    let j = 0;

    while ((i < a.length) && (j < b.length)) {
      const ca = a.codePointAt(i);
      const cb = b.codePointAt(j);

      if (ca !== cb) {
        return ca - cb;
      }

      i += (ca > 0xffff) ? 2 : 1;
      j += (cb > 0xffff) ? 2 : 1;
    }

    return (a.length - i) - (b.length - j);
  }

  /**
   * Escapes a string's content the way Flan's string syntax writes
   * it, without the surrounding quotes: `\"`, `\\`, `\n`, `\r`, `\t`, and
   * `\e` use those forms; every other control character (`U+0000` through
   * `U+001F`, and `U+007F`) and every unpaired surrogate uses `\u{...}` with
   * minimal lower case hex; everything else is literal.
   *
   * @param {string} string The string.
   * @returns {string} The escaped content.
   */
  static escapeContent(string) {
    // Most strings have nothing to escape, and checking first is the
    // cheaper way to find that out.
    if (!StringUtil.#NEEDS_ESCAPE.test(string)) {
      return string;
    }

    return StringUtil.escapeSlices(string, StringUtil.#escapeSlice);
  }

  /**
   * Escapes a string with an escaper that works character by character, a
   * slice at a time if the string is long: the engine's `replace()` gathers
   * every match of one call before it builds the result, and past about
   * 2^27 matches it fails fatally, in a way nothing can catch. A slice
   * never ends between the two halves of a surrogate pair. The escaped text
   * is checked against {@link #MAX_LENGTH} as it is made, and refused as a
   * value that cannot be written.
   *
   * @param {string} string The string.
   * @param {(slice: string) => string} escape The escaper.
   * @returns {string} The escaped text.
   * @throws {FabrivalRuntimeError} Thrown if the escaped text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static escapeSlices(string, escape) {
    const sliceLength = StringUtil.#SLICE_LENGTH;
    const maxLength   = StringUtil.#maxLength;

    if (string.length <= sliceLength) {
      const result = escape(string);

      if (result.length > maxLength) {
        throw FabrivalRuntimeError.cannotWriteTooLong(maxLength);
      }

      return result;
    }

    return StringUtil.#escapeInSlices(string, escape);
  }

  /**
   * Puts double quotes around a string's escaped content, for a writer.
   *
   * @param {string} content The escaped content.
   * @returns {string} The quoted text.
   * @throws {FabrivalRuntimeError} Thrown if the quoted text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static quoted(content) {
    if (content.length > (StringUtil.#maxLength - 2)) {
      throw FabrivalRuntimeError.cannotWriteTooLong(StringUtil.#maxLength);
    }

    return `"${content}"`;
  }

  /**
   * Runs a function with {@link #MAX_LENGTH} lowered, for a unit test of a
   * check against the limit, which cannot make strings of the real length.
   * The limit is restored when the function returns or throws.
   *
   * @param {number} maxLength The limit in effect while the function runs.
   * @param {() => *} fn The function.
   * @returns {*} What the function returns.
   */
  static _testing_withMaxLength(maxLength, fn) {
    const saved = StringUtil.#maxLength;

    StringUtil.#maxLength = maxLength;

    try {
      return fn();
    } finally {
      StringUtil.#maxLength = saved;
    }
  }

  /**
   * Gets the escape for one character that {@link #NEEDS_ESCAPE} matches:
   * one of {@link #ESCAPES}, `\u{...}`, or the character itself if it is
   * a C1 control.
   *
   * @param {string} ch The character, a one-code-unit string.
   * @returns {string} The escape.
   */
  static #escapeOf(ch) {
    const unit = ch.charCodeAt(0);

    if ((unit >= 0x80) && (unit <= 0x9f)) {
      return ch;
    }

    return StringUtil.#ESCAPES.get(ch) ?? `\\u{${unit.toString(16)}}`;
  }

  /**
   * Escapes a string, or a slice of one, for {@link #escapeContent} (by way
   * of {@link #escapeSlices}).
   *
   * @param {string} slice The string or slice.
   * @returns {string} The escaped text.
   */
  static #escapeSlice(slice) {
    return slice.replace(StringUtil.#NEEDS_ESCAPE_ALL, StringUtil.#escapeOf);
  }

  /**
   * {@link #escapeSlices} for a string longer than a slice.
   *
   * @param {string} string The string.
   * @param {(slice: string) => string} escape The escaper.
   * @returns {string} The escaped text.
   */
  static #escapeInSlices(string, escape) {
    const sliceLength = StringUtil.#SLICE_LENGTH;
    const maxLength   = StringUtil.#maxLength;
    const slices      = [];
    let   length      = 0;

    for (let at = 0; at < string.length;) {
      let end = Math.min(at + sliceLength, string.length);

      if ((end < string.length)
          && StringUtil.#isHighSurrogate(string.charCodeAt(end - 1))) {
        end--;
      }

      const slice = escape(string.slice(at, end));

      length += slice.length;

      if (length > maxLength) {
        throw FabrivalRuntimeError.cannotWriteTooLong(maxLength);
      }

      slices.push(slice);
      at = end;
    }

    return StringUtil.attempt(() => slices.join(''),
      () => FabrivalRuntimeError.cannotWriteTooLong(maxLength));
  }

  /**
   * Indicates whether a UTF-16 code unit is a high (leading) surrogate.
   *
   * @param {number} unit The code unit.
   * @returns {boolean} `true` iff so.
   */
  static #isHighSurrogate(unit) {
    return (unit >= 0xd800) && (unit <= 0xdbff);
  }

  static {
    Object.freeze(this);
  }
}
