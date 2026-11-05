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
   * Escapes a string's content the way the language's string syntax writes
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
    return StringUtil.#NEEDS_ESCAPE.test(string)
      ? string.replace(StringUtil.#NEEDS_ESCAPE_ALL, StringUtil.#escapeOf)
      : string;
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

  static {
    Object.freeze(this);
  }
}
