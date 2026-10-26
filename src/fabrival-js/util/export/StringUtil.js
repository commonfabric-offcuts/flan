/**
 * Utilities for plain JS strings.
 */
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

  static {
    Object.freeze(this);
  }
}
