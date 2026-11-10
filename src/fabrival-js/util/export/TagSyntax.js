import { IdentifierUtil } from '#x/IdentifierUtil';

/** @typedef {(text: string) => boolean} TypeTextTest A syntax's test. */

/**
 * The tag syntaxes of the interchange formats (FVAL1 and FVJ1). The general
 * **tag** syntax is `(<prefix>.)*<name>(@<version>)?`, each prefix and the
 * name an ASCII letter followed by ASCII letters and digits (any case), and
 * the version a decimal integer of at least 1 with no leading zero. The
 * version is optional on a tag with no prefix (`fid1`, `Bytes@1`) and
 * required on one with a prefix (`a.b.Widget@2`, but not `core.Globals`). A
 * hash algorithm tag is a tag in this syntax.
 *
 * A **type tag** is a tag that always has a version, whatever its prefixes
 * and case: `(<prefix>.)*<name>@<version>` (`Bytes@1`, `quote@1`,
 * `Sys.Boop@1`, but not `widget` or `fid1`). An instance's tag is a type tag.
 * An initial capital on the name is a convention for type tags, not part of
 * the syntax.
 *
 * Beside them is the broader **unquoted form**,
 * `<identifier>(.<identifier>)*(@<version>)?` with the version as in the tag
 * syntax (`core.Globals`, `a.b`), of which the tag syntax is a part. It is
 * what Flan reads as an unquoted tag, and what every grammar reads as an
 * unquoted symbol (`@core.Globals`), and so what the writers write unquoted.
 *
 * Each of these syntaxes is bounded: a text has at most
 * {@link TagSyntax.MAX_COMPONENTS} (ten) components, the prefixes and the
 * name counted together; each component is an identifier (`IdentifierUtil`),
 * so of at most `IdentifierUtil.MAX_LENGTH` (256) characters; and a version
 * has at most {@link TagSyntax.MAX_VERSION_DIGITS} (ten) digits. A text past
 * a limit is outside the syntax, like any other text that does not fit it.
 * The limits are bounded quantifiers in the regexes, so that each predicate
 * stays a single regex test; a text too short for any component to be too
 * long is tested by a like regex whose components are unbounded, which V8
 * runs faster ({@link #testFor}).
 *
 * A record key may be written unquoted if it is a tag or a whole number in
 * minimal form, a decimal integer with no sign, no `_`, and no leading zero
 * (`a`, `Tag@1`, `a.b.Thing@2`, `10`, but not `a.b`, `01`, or `-1`). That is
 * the one predicate both for what a reader takes as an unquoted key and for
 * what a writer leaves unquoted ({@link #isUnquotedKey}).
 */
export class TagSyntax {
  //
  // Static members
  //

  /**
   * @type {number} The most components a tag (or a text in the unquoted form)
   * may have, its prefixes and its name counted together.
   */
  static MAX_COMPONENTS = 10;

  /**
   * @type {number} The most digits the version of a tag (or of a text in the
   * unquoted form) may have.
   */
  static MAX_VERSION_DIGITS = 10;

  /**
   * @type {number} The most prefixes a name may have: one fewer than
   * {@link #MAX_COMPONENTS}.
   */
  static #MAX_PREFIXES = TagSyntax.MAX_COMPONENTS - 1;

  /**
   * @type {string} Pattern source for a version: a decimal integer of at
   * least 1 with no leading zero, of at most {@link #MAX_VERSION_DIGITS}
   * digits.
   */
  static #VERSION = `[1-9][0-9]{0,${TagSyntax.MAX_VERSION_DIGITS - 1}}`;

  /**
   * @type {RegExp} Matcher for a name in the unquoted form: one to
   * {@link #MAX_COMPONENTS} components joined by `.`. It is used only to
   * sort out a reader's error, so it has no short-text form.
   */
  static #NAME_REGEX = new RegExp(
    `^${TagSyntax.#prefixes(IdentifierUtil.PATTERN, 0)}`
    + `${IdentifierUtil.PATTERN}$`);

  /**
   * @type {TypeTextTest} Test for the tag syntax: a single component with an
   * optional version, or prefixed components with a required one (see
   * {@link #tagPattern}).
   */
  static #TAG_TEST = TagSyntax.#testFor(
    (component) => `^(?:${TagSyntax.#tagPattern(component)})$`);

  /**
   * @type {TypeTextTest} Test for the type tag syntax: up to
   * {@link #MAX_COMPONENTS} components, the last with a required version.
   * This is the type tag syntax of section 2.5.1 of the Common Fabric `labs`
   * project's `docs/specs/space-model-formal-spec/1-fabric-values.md`, with
   * this project's size limits.
   */
  static #TYPE_TAG_TEST = TagSyntax.#testFor(
    (component) => `^${TagSyntax.#prefixes(component, 0)}`
      + `${component}@${TagSyntax.#VERSION}$`);

  /**
   * @type {TypeTextTest} Test for the unquoted form: up to
   * {@link #MAX_COMPONENTS} components with an optional version, whatever
   * the prefixes. The tag syntax is the part of it whose prefixes, if any,
   * come with a version.
   */
  static #UNQUOTED_TEST = TagSyntax.#testFor(
    (component) => `^${TagSyntax.#prefixes(component, 0)}`
      + `${component}(?:@${TagSyntax.#VERSION})?$`);

  /**
   * @type {TypeTextTest} Test for an unquoted record key: the tag syntax, or
   * a whole number in minimal form, of any length. One test rather than two,
   * since a reader and a writer each ask it once per key.
   */
  static #UNQUOTED_KEY_TEST = TagSyntax.#testFor(
    (component) =>
      `^(?:${TagSyntax.#tagPattern(component)}|0|[1-9][0-9]*)$`);

  /**
   * Indicates whether a text is a tag, per the syntax described in the class
   * header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a tag.
   */
  static isTag(text) {
    return TagSyntax.#TAG_TEST(text);
  }

  /**
   * Indicates whether a text is a type tag, per the syntax described in the
   * class header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a type tag.
   */
  static isTypeTag(text) {
    return TagSyntax.#TYPE_TAG_TEST(text);
  }

  /**
   * Indicates whether a text is in the unquoted form described in the class
   * header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is in the unquoted form.
   */
  static isUnquoted(text) {
    return TagSyntax.#UNQUOTED_TEST(text);
  }

  /**
   * Indicates whether a text may be written unquoted as a record key: a tag,
   * or a whole number in minimal form, per the class header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it may be an unquoted record key.
   */
  static isUnquotedKey(text) {
    return TagSyntax.#UNQUOTED_KEY_TEST(text);
  }

  /**
   * Finds what keeps a text out of the unquoted form described in the class
   * header, for a reader's error: its name (the part before the first `@`),
   * if that is not a `.`-joined run of at most {@link #MAX_COMPONENTS}
   * identifiers, and otherwise its version (the part after the `@`), which
   * is then not a decimal integer of at least 1 with no leading zero and at
   * most {@link #MAX_VERSION_DIGITS} digits.
   *
   * @param {string} text The text.
   * @returns {?('name'|'version')} The malformed part, or `null` if the text
   *   is in the unquoted form.
   */
  static unquotedFlaw(text) {
    if (TagSyntax.#UNQUOTED_TEST(text)) {
      return null;
    }

    const at   = text.indexOf('@');
    const name = (at < 0) ? text : text.slice(0, at);

    // With the name in the form, only the version can keep the text out.
    return TagSyntax.#NAME_REGEX.test(name) ? 'version' : 'name';
  }

  /**
   * Makes the pattern source for the prefixes before a name: each a component
   * and its `.`, at least `min` and at most {@link #MAX_PREFIXES} of them.
   *
   * @param {string} component Pattern source for a component.
   * @param {number} min The fewest prefixes.
   * @returns {string} The pattern source.
   */
  static #prefixes(component, min) {
    return `(?:${component}\\.){${min},${TagSyntax.#MAX_PREFIXES}}`;
  }

  /**
   * Makes the pattern source for the tag syntax, as alternatives to be
   * grouped: a single component with an optional version, or prefixed
   * components with a required one. This is the tag syntax of section 2.5.1
   * of the Common Fabric `labs` project's
   * `docs/specs/space-model-formal-spec/1-fabric-values.md`, with this
   * project's size limits.
   *
   * @param {string} component Pattern source for a component.
   * @returns {string} The pattern source.
   */
  static #tagPattern(component) {
    const version = TagSyntax.#VERSION;

    return `${component}(?:@${version})?`
      + `|${TagSyntax.#prefixes(component, 1)}${component}@${version}`;
  }

  /**
   * Makes the test for one syntax, given its pattern source in terms of a
   * component's. The test is one regex match, by one of two regexes built
   * from that source: for a text of at most `IdentifierUtil.MAX_LENGTH`
   * characters, in which no component can be too long, one whose components
   * are unbounded (`IdentifierUtil.UNBOUNDED_PATTERN`); and for any longer
   * text, one whose components are bounded (`IdentifierUtil.PATTERN`). The
   * two agree on every text the first is given, and V8 runs the first
   * markedly faster, on the short texts that are the common case.
   *
   * @param {(component: string) => string} sourceOf Makes the anchored
   *   pattern source from a component's.
   * @returns {TypeTextTest} The test.
   */
  static #testFor(sourceOf) {
    const shortRegex = new RegExp(sourceOf(IdentifierUtil.UNBOUNDED_PATTERN));
    const longRegex  = new RegExp(sourceOf(IdentifierUtil.PATTERN));
    const maxShort   = IdentifierUtil.MAX_LENGTH;

    return (text) =>
      ((text.length <= maxShort) ? shortRegex : longRegex).test(text);
  }

  static {
    Object.freeze(this);
  }
}
