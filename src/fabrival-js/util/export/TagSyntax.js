/**
 * The tag syntax of the interchange formats (FVAL1 and FVJ1), which instance
 * type tags and hash algorithm tags share: `(<prefix>.)*<name>(@<version>)?`,
 * each prefix and the name an ASCII letter followed by ASCII letters and
 * digits (any case), and the version a decimal integer of at least 1 with no
 * leading zero. The version is optional on a single-component tag (`fid1`,
 * `Bytes@1`) and required when there is a prefix (`a.b.Widget@2`, but not
 * `core.Globals`). An initial capital on the name is a convention for
 * instance tags, not part of the syntax.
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
   * Indicates whether a text is a tag, per the syntax described in the class
   * header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a tag.
   */
  static isTag(text) {
    return TagSyntax.#TAG_REGEX.test(text);
  }

  static {
    Object.freeze(this);
  }
}
