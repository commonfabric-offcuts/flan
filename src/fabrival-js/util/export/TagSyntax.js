import { IdentifierUtil } from '#x/IdentifierUtil';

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
 * Beside them is the broader **unquoted form**: the tag syntax, or else
 * `<identifier>(.<identifier>)*(@<version>)?` with the version, as in the tag
 * syntax, a decimal integer of at least 1 with no leading zero (`core.Globals`,
 * `a.b`). It is what Flan reads as an unquoted tag, and what every grammar
 * reads as an unquoted symbol (`@core.Globals`), and so what the writers write
 * unquoted.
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
   * @type {string} Pattern source for the tag syntax, as alternatives to be
   * grouped: a single component with an optional version, or prefixed
   * components with a required one. This is the tag syntax of section 2.5.1
   * of the Common Fabric `labs` project's
   * `docs/specs/space-model-formal-spec/1-fabric-values.md`.
   */
  static #TAG_PATTERN =
    '[A-Za-z][A-Za-z0-9]*(?:@[1-9][0-9]*)?'
    + '|(?:[A-Za-z][A-Za-z0-9]*\\.)+[A-Za-z][A-Za-z0-9]*@[1-9][0-9]*';

  /** @type {RegExp} Matcher for the tag syntax; see {@link #TAG_PATTERN}. */
  static #TAG_REGEX = new RegExp(`^(?:${TagSyntax.#TAG_PATTERN})$`);

  /**
   * @type {RegExp} Matcher for an unquoted record key: the tag syntax (see
   * {@link #TAG_PATTERN}), or a whole number in minimal form. One regex
   * rather than two tests, since a reader and a writer each ask it once per
   * key.
   */
  static #UNQUOTED_KEY_REGEX =
    new RegExp(`^(?:${TagSyntax.#TAG_PATTERN}|0|[1-9][0-9]*)$`);

  /**
   * @type {RegExp} Matcher for the type tag syntax: any number of prefixed
   * components, then a name with a required version. This is the type tag
   * syntax of the same section of the same specification.
   */
  static #TYPE_TAG_REGEX =
    /^(?:[A-Za-z][A-Za-z0-9]*\.)*[A-Za-z][A-Za-z0-9]*@[1-9][0-9]*$/;

  /**
   * @type {RegExp} Matcher for a version of a text in the unquoted form: a
   * decimal integer of at least 1 with no leading zero.
   */
  static #VERSION_REGEX = /^[1-9][0-9]*$/;

  /**
   * Indicates whether a text is a tag, per the syntax described in the class
   * header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a tag.
   */
  static isTag(text) {
    return TagSyntax.#TAG_REGEX.test(text);
  }

  /**
   * Indicates whether a text is a type tag, per the syntax described in the
   * class header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a type tag.
   */
  static isTypeTag(text) {
    return TagSyntax.#TYPE_TAG_REGEX.test(text);
  }

  /**
   * Indicates whether a text is in the unquoted form described in the class
   * header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is in the unquoted form.
   */
  static isUnquoted(text) {
    return TagSyntax.unquotedFlaw(text) === null;
  }

  /**
   * Indicates whether a text may be written unquoted as a record key: a tag,
   * or a whole number in minimal form, per the class header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it may be an unquoted record key.
   */
  static isUnquotedKey(text) {
    return TagSyntax.#UNQUOTED_KEY_REGEX.test(text);
  }

  /**
   * Finds what keeps a text out of the unquoted form described in the class
   * header, for a reader's error: its name (the part before the first `@`),
   * if that is not a `.`-joined run of identifiers, and otherwise its
   * version (the part after the `@`), if that is not a decimal integer of at
   * least 1 with no leading zero.
   *
   * @param {string} text The text.
   * @returns {?('name'|'version')} The malformed part, or `null` if the text
   *   is in the unquoted form.
   */
  static unquotedFlaw(text) {
    if (TagSyntax.isTag(text)) {
      return null;
    }

    const at      = text.indexOf('@');
    const name    = (at < 0) ? text : text.slice(0, at);
    const version = (at < 0) ? null : text.slice(at + 1);

    if (!IdentifierUtil.isHierarchicalIdentifier(name)) {
      return 'name';
    } else if ((version !== null)
        && !TagSyntax.#VERSION_REGEX.test(version)) {
      return 'version';
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
