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
   * Indicates whether the given string is a hierarchical identifier: one or
   * more identifiers joined by single `.`s, as an instance tag's name may
   * be (`core.Globals`).
   *
   * @param {string} string The string in question.
   * @returns {boolean} `true` iff `string` is a hierarchical identifier.
   */
  static isHierarchicalIdentifier(string) {
    return (typeof string === 'string') && (string !== '')
      && string.split('.').every((s) => IdentifierUtil.#IDENTIFIER_REGEX.test(s));
  }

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
