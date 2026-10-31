/**
 * The text forms JSON writers share: how a string is quoted and escaped, and
 * how a finite float is spelled.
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
   * Spells a finite float as a JSON number: the shortest round-trip digits
   * of ECMA-262 `Number::toString(x, 10)`, which JSON's number grammar
   * accepts (`42`, `0.1`, `1e+21`, `5e-324`), and `-0` for negative zero,
   * which that operation spells as `0`.
   *
   * @param {number} value The float, which must be finite.
   * @returns {string} The JSON number.
   */
  static floatText(value) {
    return Object.is(value, -0) ? '-0' : String(value);
  }

  /**
   * Writes a string as a JSON string literal: `"` and `\` escaped as `\"`
   * and `\\`, the control characters below U+0020 as `\b`, `\f`, `\n`, `\r`,
   * and `\t` where JSON has those escapes and `\u00xx` (lowercase hex)
   * otherwise, a lone surrogate as `\uxxxx` (lowercase hex), and every other
   * character, including `/`, DEL, and U+2028, as itself.
   *
   * @param {string} string The string.
   * @returns {string} The literal, quotes included.
   */
  static stringText(string) {
    const parts = ['"'];

    for (let i = 0; i < string.length; i++) {
      const c    = string[i];
      const unit = string.charCodeAt(i);

      const simple = JsonText.#SIMPLE_ESCAPES.get(c);

      if (simple !== undefined) {
        parts.push(simple);
      } else if (unit < 0x20) {
        parts.push(`\\u${unit.toString(16).padStart(4, '0')}`);
      } else if ((unit >= 0xd800) && (unit <= 0xdbff)
          && (i + 1 < string.length)
          && (string.charCodeAt(i + 1) >= 0xdc00)
          && (string.charCodeAt(i + 1) <= 0xdfff)) {
        parts.push(c, string[i + 1]);
        i++;
      } else if ((unit >= 0xd800) && (unit <= 0xdfff)) {
        parts.push(`\\u${unit.toString(16)}`);
      } else {
        parts.push(c);
      }
    }

    parts.push('"');
    return parts.join('');
  }

  static {
    Object.freeze(this);
  }
}
