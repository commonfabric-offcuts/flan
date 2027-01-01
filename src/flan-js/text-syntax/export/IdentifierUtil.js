import { MessageText } from '#x/MessageText';
import { ReservedWords } from '#x/ReservedWords';

/**
 * Utilities for "identifiers," as the manual's `flan/values.md` defines them: a
 * non-empty sequence of ASCII letters, digits, and `_`, of length up to
 * {@link IdentifierUtil.MAX_LENGTH} (100), which starts with a letter or `_`
 * (so `_`, `_x`, and `a__b_` are identifiers, and `1a` is not). An identifier
 * is exactly a tag (`TagSyntax`) of one component and no version, and the tag
 * syntax builds its components from {@link IdentifierUtil.PATTERN} (and
 * {@link IdentifierUtil.UNBOUNDED_PATTERN}) so that the two cannot drift apart.
 */
export class IdentifierUtil {
  //
  // Static members
  //

  /**
   * @type {number} The most characters an identifier may have. It is also
   * the most a tag's component may have, since a component is an identifier.
   */
  static MAX_LENGTH = 100;

  /**
   * @type {string} Pattern source for the identifier syntax, unanchored, for
   * a regex to be built from (as `TagSyntax` builds its components). The
   * length limit is a bounded quantifier, so a matcher built from it needs no
   * separate length check.
   */
  static PATTERN =
    `[A-Za-z_][A-Za-z0-9_]{0,${IdentifierUtil.MAX_LENGTH - 1}}`;

  /**
   * @type {string} Pattern source for the identifier syntax without its
   * length limit, unanchored: for a matcher which is only ever given a text
   * of at most {@link #MAX_LENGTH} characters, in which no identifier can be
   * too long. `TagSyntax` matches a text of at most that length with this
   * form and a longer one with {@link #PATTERN}. That split is based on a
   * measurement of V8 14.6 (Node 26, 2026), not on anything the language
   * guarantees: on that engine, this form read an identifier of 5 to 100
   * characters at under a nanosecond a character, and the bounded form at
   * nearly two. Measure again before relying on the figures.
   */
  static UNBOUNDED_PATTERN = '[A-Za-z_][A-Za-z0-9_]*';

  /** @type {RegExp} Matcher for the identifier syntax. */
  static #IDENTIFIER_REGEX = new RegExp(`^${IdentifierUtil.PATTERN}$`);

  /**
   * Indicates whether the given string is an identifier.
   *
   * @param {string} string The string in question.
   * @returns {boolean} `true` iff `string` is an identifier.
   */
  static isIdentifier(string) {
    return IdentifierUtil.#IDENTIFIER_REGEX.test(string);
  }

  /**
   * Gets the text of a name as Flan writes one after a `.` (a method's or a
   * getter's), as an error message shows it: as is for an identifier, and
   * otherwise as the string literal that denotes it (`"get length"`,
   * `"op +"`), its content as a message shows a string's
   * (`MessageText.contentOf()`). For a name of ordinary length: it is
   * escaped in one piece, not in slices with a check against the longest
   * string, as a writer's strings are.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static nameTextOf(name) {
    return IdentifierUtil.isIdentifier(name)
      ? name
      : `"${MessageText.contentOf(name)}"`;
  }

  /**
   * Gets the text of a name (a method's, or one imported from a source) as an
   * error message shows it where it stands by itself, and not after a `.`: as
   * {@link #nameTextOf} gives it, but with a reserved word as a string literal
   * too, as by itself it would be read as the word.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static loneNameTextOf(name) {
    return ReservedWords.has(name)
      ? `"${name}"`
      : IdentifierUtil.nameTextOf(name);
  }

  static {
    Object.freeze(this);
  }
}
