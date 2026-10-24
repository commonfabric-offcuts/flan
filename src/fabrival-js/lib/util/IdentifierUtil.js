/**
 * Utilities for "identifiers," as the top-level `README.md` defines them: a
 * non-empty sequence of ASCII alphanumerics, of length up to 256, which starts
 * with a letter.
 */
export class IdentifierUtil {
  //
  // Static members
  //

  /** @type {RegExp} Matcher for the identifier syntax. */
  static #IDENTIFIER_REGEX = /^[A-Za-z][A-Za-z0-9]{0,255}$/;

  /**
   * Indicates whether the given string is an identifier.
   *
   * @param {string} string The string in question.
   * @returns {boolean} `true` iff `string` is an identifier.
   */
  static isIdentifier(string) {
    return IdentifierUtil.#IDENTIFIER_REGEX.test(string);
  }

  static {
    Object.freeze(this);
  }
}
