import { FlanRuntimeError } from '@this/error';
import { FlanText, StringEscapes, TextBuilder } from '@this/text-syntax';

/** Utilities for plain JS strings. */
export class StringUtil {
  //
  // Static members
  //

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
   * @type {Set<string>} The characters {@link #trim} takes as whitespace.
   */
  static #WHITESPACE = new Set(
    '\t\n\v\f\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007'
    + '\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff');

  /**
   * @returns {number} The most UTF-16 code units a string can hold in this
   * implementation: 2^29 - 24 (536,870,888), the bound of V8 (its
   * `String::kMaxLength` on a 64-bit host), the engine of Node and of
   * Chromium, which is lower than those of the other major engines:
   * SpiderMonkey's `JSString::MAX_LENGTH` is 2^30 - 2, and JavaScriptCore's
   * `JSString::MaxLength` is 2^31 - 1 (see this package's `README.md`).
   * Not a rule of the data model. Whatever makes a string from input or for
   * output checks against this first, and throws an error of its own for a
   * string that would be longer, before making it. (A getter only so that a
   * unit test can lower the limit in effect, as no test can make strings this
   * long.)
   */
  static get MAX_LENGTH() {
    return StringUtil.#maxLength;
  }

  /**
   * Escapes a string's content the way Flan's string syntax writes
   * it, without the surrounding quotes: `\"`, `\\`, `\n`, `\r`, `\t`, and
   * `\e` use those forms; every other ASCII control character (`U+0000`
   * through `U+001F`, and `U+007F`) and every unpaired surrogate is written
   * in a `\u{...}` escape, with minimal lower case hex, one escape for each
   * run of them, its code points separated by `,` (compact) or `, `
   * (spaced); everything else is literal.
   *
   * @param {string} string The string.
   * @param {boolean} [spaced] Whether to separate the code points of an
   *   escape with `, ` rather than `,`, as indented output does.
   *   Default `false`.
   * @returns {string} The escaped content.
   */
  static escapeContent(string, spaced = false) {
    // Most strings have nothing to escape, and checking first is the
    // cheaper way to find that out.
    if (!StringEscapes.needsContentEscape(string)) {
      return string;
    } else if (FlanText.hasMark(string)) {
      return StringUtil.#escapeByPoint(
        string, spaced, StringEscapes.namedEscapeOf);
    }

    const escaper = spaced
      ? StringEscapes.CONTENT_ESCAPER_SPACED
      : StringEscapes.CONTENT_ESCAPER;

    return StringUtil.escapeSlices(string, escaper);
  }

  /**
   * Escapes the content of one line of a multi-line string, the way Flan's
   * string syntax writes it: as {@link #escapeContent} does, except that a
   * quote is literal.
   *
   * @param {string} line The line's content, with no newline in it.
   * @param {boolean} [spaced] As for {@link #escapeContent}. Default `false`.
   * @returns {string} The escaped content.
   */
  static escapeLine(line, spaced = false) {
    if (!StringEscapes.needsLineEscape(line)) {
      return line;
    } else if (FlanText.hasMark(line)) {
      return StringUtil.#escapeByPoint(line, spaced,
        (char) => ((char === '"') ? null : StringEscapes.namedEscapeOf(char)));
    }

    return StringUtil.escapeSlices(line,
      spaced ? StringEscapes.LINE_ESCAPER_SPACED : StringEscapes.LINE_ESCAPER);
  }

  /**
   * Escapes a string with an escaper that works character by character, a slice
   * at a time if the string is long: the engine's `replace()` gathers every
   * match of one call before it builds the result, and past about 2^27 matches
   * it fails fatally, in a way nothing can catch. A slice never ends between
   * the two halves of a surrogate pair, nor inside a run of characters that
   * one `\u{...}` escape covers, unless the run began before the slice did.
   * We check the escaped text against
   * {@link #MAX_LENGTH} as we make it, and throw a runtime error for it as a
   * value that cannot be written.
   *
   * @param {string} string The string.
   * @param {(slice: string) => string} escape The escaper.
   * @returns {string} The escaped text.
   * @throws {FlanRuntimeError} Thrown if the escaped text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static escapeSlices(string, escape) {
    const sliceLength = StringUtil.#SLICE_LENGTH;
    const maxLength   = StringUtil.#maxLength;

    if (string.length <= sliceLength) {
      const result = escape(string);

      if (result.length > maxLength) {
        throw FlanRuntimeError.cannotWriteTooLong(maxLength);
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
   * @throws {FlanRuntimeError} Thrown if the quoted text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static quoted(content) {
    if (content.length > (StringUtil.#maxLength - 2)) {
      throw FlanRuntimeError.cannotWriteTooLong(StringUtil.#maxLength);
    }

    return `"${content}"`;
  }

  /**
   * Gets a string without the whitespace at its ends, of the kinds which
   * ECMAScript defines. This is for a text a person typed: what Flan and the
   * data formats take as whitespace is just the space, tab, newline, and
   * carriage return. The characters are written out here, where the string
   * method `trim()` has those of the host's version of Unicode.
   *
   * @param {string} string The string.
   * @returns {string} The string, trimmed.
   */
  static trim(string) {
    let start = 0;
    let end   = string.length;

    while ((start < end) && StringUtil.#WHITESPACE.has(string[start])) {
      start++;
    }

    while ((start < end) && StringUtil.#WHITESPACE.has(string[end - 1])) {
      end--;
    }

    return string.slice(start, end);
  }

  /**
   * Runs a function with {@link #MAX_LENGTH} lowered, for a unit test of a
   * check against the limit, which cannot make strings of the real length.
   * Restores the limit when the function returns or throws.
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
   * Escapes text with a mark in it (see `FlanText`), for
   * {@link #escapeContent} and {@link #escapeLine}, with the check
   * {@link #escapeSlices} makes.
   *
   * @param {string} text The text.
   * @param {boolean} spaced As for {@link #escapeContent}.
   * @param {(char: string) => ?string} namedOf Function which gets the escape
   *   of its own which a character has, or `null`.
   * @returns {string} The escaped text.
   * @throws {FlanRuntimeError} Thrown if the escaped text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static #escapeByPoint(text, spaced, namedOf) {
    const maxLength = StringUtil.#maxLength;
    const builder   = new TextBuilder();

    StringEscapes.escapeByPoint(text, spaced ? ', ' : ',', namedOf,
      StringEscapes.isUnicodeEscaped,
      (piece) => {
        if ((builder.length + piece.length) > maxLength) {
          throw FlanRuntimeError.cannotWriteTooLong(maxLength);
        }

        builder.add(piece);
      });

    return builder.text;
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

      if ((end < string.length)
          && StringEscapes.isUnicodeEscaped(string.charCodeAt(end - 1))
          && StringEscapes.isUnicodeEscaped(string.charCodeAt(end))) {
        // End the slice before the run that the end would cut, if the run
        // begins in the slice.
        let runStart = end - 1;

        while ((runStart > at)
            && StringEscapes.isUnicodeEscaped(
              string.charCodeAt(runStart - 1))) {
          runStart--;
        }

        if (runStart > at) {
          end = runStart;
        }
      }

      const slice = escape(string.slice(at, end));

      length += slice.length;

      if (length > maxLength) {
        throw FlanRuntimeError.cannotWriteTooLong(maxLength);
      }

      slices.push(slice);
      at = end;
    }

    return slices.join('');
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
