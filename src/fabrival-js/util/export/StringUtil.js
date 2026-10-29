/** Utilities for plain JS strings. */
export class StringUtil {
  //
  // Static members
  //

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
   * it, without the surrounding quotes: `\"`, `\\`, `\n`, `\r`, and `\t`
   * use those forms; every other control character (`U+0000` through
   * `U+001F`, and `U+007F`) and every unpaired surrogate uses `\u{...}` with
   * minimal lower case hex; everything else is literal.
   *
   * @param {string} string The string.
   * @returns {string} The escaped content.
   */
  static escapeContent(string) {
    const parts = [];

    for (const ch of string) {
      const cp = ch.codePointAt(0);

      switch (ch) {
        case '"':  parts.push('\\"');  continue;
        case '\\': parts.push('\\\\'); continue;
        case '\n': parts.push('\\n');  continue;
        case '\r': parts.push('\\r');  continue;
        case '\t': parts.push('\\t');  continue;
        case '\x1b': parts.push('\\e'); continue;
      }

      if ((cp < 0x20) || (cp === 0x7f) || ((cp >= 0xd800) && (cp <= 0xdfff))) {
        parts.push(`\\u{${cp.toString(16)}}`);
      } else {
        parts.push(ch);
      }
    }

    return parts.join('');
  }

  static {
    Object.freeze(this);
  }
}
