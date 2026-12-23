import { FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';
import { StringUtil } from '@this/util';

/**
 * The text forms JSON writers share: how a string is quoted and escaped, and
 * how a finite float is written.
 */
export class JsonText {
  //
  // Static members
  //

  /**
   * @type {Map<string, string>} The one-character JSON escapes, by the
   * character they stand for.
   */
  static #SIMPLE_ESCAPES = new Map([
    ['"', '\\"'], ['\\', '\\\\'], ['\b', '\\b'], ['\f', '\\f'],
    ['\n', '\\n'], ['\r', '\\r'], ['\t', '\\t']
  ]);

  /**
   * @type {RegExp} Matcher for each character that {@link #stringText}
   * might escape: a quote, a backslash, a control character, or an unpaired
   * surrogate (which, under the `u` flag, is a character of its own and
   * category `Cs`; a paired one is part of its code point). Category `Cc`
   * also covers DEL and the C1 controls, `U+007F` through `U+009F`, which
   * are written as themselves.
   */
  static #NEEDS_ESCAPE = /["\\\p{Cc}\p{Cs}]/u;

  /**
   * @type {RegExp} {@link #NEEDS_ESCAPE}, global, for replacing every match.
   */
  static #NEEDS_ESCAPE_ALL = new RegExp(JsonText.#NEEDS_ESCAPE, 'gu');

  /**
   * Gets the JSON number text of a finite float: the shortest round-trip digits
   * of ECMA-262 `Number::toString(x, 10)`, which JSON's number grammar accepts
   * (`42`, `0.1`, `1e+21`, `5e-324`), and `-0` for negative zero, which that
   * operation writes as `0`.
   *
   * @param {number} value The float, which must be finite.
   * @returns {string} The JSON number.
   */
  static floatText(value) {
    return Object.is(value, -0) ? '-0' : String(value);
  }

  /**
   * Writes a string as a JSON string literal: `"` and `\` escaped as `\"` and
   * `\\`, the control characters below U+0020 as `\b`, `\f`, `\n`, `\r`, and
   * `\t` where JSON has those escapes and `\u00xx` (lowercase hex) otherwise,
   * an unpaired surrogate as `\uxxxx` (lowercase hex), and every other
   * character, including `/`, DEL, and U+2028, as itself. This is the escaping
   * of ECMA-262 `QuoteJSONString`, which `JSON.stringify()` uses.
   *
   * @param {string} text The string's text, in the form `FlanText` defines.
   * @param {string} formatName The name of the format it is written in, for an
   *   error: `json` or `fvj1`.
   * @returns {string} The literal, quotes included.
   * @throws {FlanRuntimeError} Thrown if the string has a split surrogate pair,
   *   whose escapes would be read as the pair.
   */
  static stringText(text, formatName) {
    const string = FlanText.toUtf16ElseNull(text);

    if (string === null) {
      throw FlanRuntimeError.cannotWriteSplitSurrogatePair(formatName);
    }

    // Most strings have nothing to escape, and checking first is the
    // cheaper way to find that out.
    const content = JsonText.#NEEDS_ESCAPE.test(string)
      ? StringUtil.escapeSlices(string, JsonText.#escapeSlice)
      : string;

    return StringUtil.quoted(content);
  }

  /**
   * Gets the escape for one character that {@link #NEEDS_ESCAPE} matches:
   * one of {@link #SIMPLE_ESCAPES}, `\uxxxx` (lowercase hex), or the
   * character itself if it is DEL or a C1 control.
   *
   * @param {string} ch The character, a one-code-unit string.
   * @returns {string} The escape.
   */
  static #escapeOf(ch) {
    const unit = ch.charCodeAt(0);

    if ((unit >= 0x7f) && (unit <= 0x9f)) {
      return ch;
    }

    return JsonText.#SIMPLE_ESCAPES.get(ch)
      ?? `\\u${unit.toString(16).padStart(4, '0')}`;
  }

  /**
   * Escapes a string, or a slice of one, for {@link #stringText} (by way of
   * `StringUtil.escapeSlices()`).
   *
   * @param {string} slice The string or slice.
   * @returns {string} The escaped text.
   */
  static #escapeSlice(slice) {
    return slice.replace(JsonText.#NEEDS_ESCAPE_ALL, JsonText.#escapeOf);
  }

  static {
    Object.freeze(this);
  }
}
