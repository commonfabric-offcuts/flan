import { IdentifierUtil } from '#x/IdentifierUtil';

/**
 * The tag syntax of the interchange formats (FVAL1 and FVJ1), which instance
 * type tags and hash algorithm tags share: `(<prefix>.)*<name>(@<version>)?`,
 * each prefix and the name an ASCII letter followed by ASCII letters and
 * digits (any case), and the version a decimal integer of at least 1 with no
 * leading zero. The version is optional on a single-component tag (`fid1`,
 * `Bytes@1`) and required when there is a prefix (`a.b.Widget@2`, but not
 * `core.Globals`). An initial capital on the name is a convention for
 * instance tags, not part of the syntax.
 *
 * Beside it is the broader **unquoted form**: the tag syntax, or else
 * `<identifier>(.<identifier>)*(@<version>)?` with the version a minimal
 * whole number, `0` included (`core.Globals`, `Abc@0`). It is what the `fvi`
 * language reads as an unquoted tag, and what every grammar reads as an
 * unquoted symbol (`@core.Globals`), and so what the writers write unquoted.
 */
export class TagSyntax {
  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for the tag syntax: a single component with an
   * optional version, or prefixed components with a required one. Adapted
   * from the tag syntax of section 2.5.1 of the Common Fabric `labs`
   * project's `docs/specs/space-model-formal-spec/1-fabric-values.md`, with
   * any case in each component and no version required without a prefix.
   */
  static #TAG_REGEX = new RegExp(
    '^(?:[A-Za-z][A-Za-z0-9]*(?:@[1-9][0-9]*)?'
    + '|(?:[A-Za-z][A-Za-z0-9]*\\.)+[A-Za-z][A-Za-z0-9]*@[1-9][0-9]*)$');

  /**
   * @type {RegExp} Matcher for a minimal whole number, the version of a text
   * in the unquoted form.
   */
  static #WHOLE_NUMBER_REGEX = /^(?:0|[1-9][0-9]*)$/;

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
   * Finds what keeps a text out of the unquoted form described in the class
   * header, for a reader's error: its name (the part before the first `@`),
   * if that is not a `.`-joined run of identifiers, and otherwise its
   * version (the part after the `@`), if that is not a minimal whole number.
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
        && !TagSyntax.#WHOLE_NUMBER_REGEX.test(version)) {
      return 'version';
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
