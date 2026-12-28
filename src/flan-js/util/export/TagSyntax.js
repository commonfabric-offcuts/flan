import { IdentifierUtil } from '@this/text-syntax';

/** @typedef {(text: string) => boolean} TypeTextTest A syntax's test. */

/**
 * The tag syntaxes of the interchange formats (FVAL1 and FVJ1). The general
 * **tag** syntax is `(<prefix>.)*<name>(@<version>)?`, each prefix and the
 * name an identifier (`IdentifierUtil`: an ASCII letter or `_`, followed by
 * ASCII letters, digits, and `_`, in any case), and the version a decimal
 * integer of at least 1 with no leading zero. The version is optional on a
 * tag with no prefix (`fid1`, `Bytes@1`, `my_hash`) and required on one with
 * a prefix (`a.b.Widget@2`, but not `com.example.Draft`). A hash algorithm tag
 * is a tag in this syntax.
 *
 * A **type tag** is a tag that always has a version, whatever its prefixes
 * and case: `(<prefix>.)*<name>@<version>` (`Bytes@1`, `quote@1`,
 * `Sys.Boop@1`, but not `widget` or `fid1`). A pickle's tag is a type tag.
 * An initial capital on the name is a convention for type tags, not part of
 * the syntax.
 *
 * Beside them is the broader **unquoted form**,
 * `<identifier>(.<identifier>)*(@<version>)?` with the version as in the tag
 * syntax (`com.example.Draft`, `a.b`), of which the tag syntax is a part. It is
 * what Flan reads as an unquoted hash tag, and what every grammar reads as an
 * unquoted symbol (`@com.example.Draft`), and so what the writers write
 * unquoted.
 *
 * An unquoted pickle tag in Flan is the unquoted form less a single
 * identifier with no version (`widget`), which is left out so that `#`
 * followed by an identifier is not a pickle. That is the one predicate both
 * for what Flan's reader takes as an unquoted pickle tag and for what the
 * `debug` writer leaves unquoted ({@link #isUnquotedPickleTag}).
 *
 * Each of these syntaxes is bounded: a text has at most
 * {@link TagSyntax.MAX_COMPONENTS} (ten) components, the prefixes and the
 * name counted together; each component is an identifier (`IdentifierUtil`),
 * so of at most `IdentifierUtil.MAX_LENGTH` (100) characters; and a version
 * has at most {@link TagSyntax.MAX_VERSION_DIGITS} (ten) digits. A text past
 * a limit is outside the syntax, like any other text that does not fit it.
 * The limits are bounded quantifiers in the regexes, so that each predicate
 * stays a single regex test; a text too short for any component to be too
 * long is tested by a like regex whose components are unbounded
 * ({@link #testFor}).
 *
 * A record key may be written unquoted if it is a tag or a whole number in
 * minimal form, a decimal integer with no sign, no `_`, and no leading zero
 * (`a`, `Tag@1`, `a.b.Thing@2`, `10`, but not `a.b`, `01`, or `-1`). That is
 * the one predicate both for what a reader takes as an unquoted key and for
 * what a writer leaves unquoted ({@link #isUnquotedKey}).
 *
 * The regexes are the definition of these syntaxes. In front of them, each
 * predicate first calls a hand scanner ({@link #shapeOf}), one pass over the
 * text's character codes, which decides the common texts itself and defers the
 * rest to the regexes: a text that starts with a letter or `_` and is at most
 * {@link #MAX_FAST_LENGTH} characters long, with at most
 * {@link #MAX_FAST_COMPONENTS} components and a version of at most
 * {@link #MAX_FAST_VERSION_DIGITS} digits. Within those bounds none of the
 * syntaxes' limits can bind, so the scanner's result is the regexes'; see
 * {@link #shapeOf} for the argument. {@link #isTag} and {@link #isUnquotedKey}
 * call the scanner only for a text of at most {@link #MAX_FAST_TAG_LENGTH}
 * characters, since their regexes take a long identifier faster than the
 * scanner does.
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
   * @type {number} The longest text the hand scanner ({@link #shapeOf})
   * decides. It is well under `IdentifierUtil.MAX_LENGTH`, so that no component
   * of such a text can be too long.
   */
  static #MAX_FAST_LENGTH = 49;

  /**
   * @type {number} The longest text that {@link #isTag} and
   * {@link #isUnquotedKey} call the hand scanner for. Their regexes begin with
   * the single-component alternative. The length is based on a measurement of
   * V8 14.6 (Node 26, 2026): on that engine, that alternative read an
   * identifier at under a nanosecond a character after a fixed cost of about 16
   * nanoseconds, and the scanner at about one and a half a character after
   * about 9 (`charCodeAt()` on strings of mixed representations), so the
   * scanner was the faster of the two up to about this length. Measure again
   * before relying on the figures or changing the length. The other predicates'
   * regexes begin with the prefixes, which costs more on every text, so they
   * call the scanner for anything up to {@link #MAX_FAST_LENGTH}.
   */
  static #MAX_FAST_TAG_LENGTH = 10;

  /**
   * @type {number} The most components a text the hand scanner decides may
   * have. It is under {@link #MAX_COMPONENTS}.
   */
  static #MAX_FAST_COMPONENTS = 4;

  /**
   * @type {number} The most version digits a text the hand scanner decides may
   * have. It is under {@link #MAX_VERSION_DIGITS}.
   */
  static #MAX_FAST_VERSION_DIGITS = 3;

  /**
   * @type {number} The most prefixes a name may have: one fewer than
   * {@link #MAX_COMPONENTS}.
   */
  static #MAX_PREFIXES = TagSyntax.MAX_COMPONENTS - 1;

  /**
   * @type {number} Shape ({@link #shapeOf}): the scanner leaves the text to
   * the regexes.
   */
  static #SHAPE_DEFER = -1;

  /**
   * @type {number} Shape ({@link #shapeOf}): the text is not in any of the
   * syntaxes, an unquoted record key included.
   */
  static #SHAPE_NONE = 0;

  /**
   * @type {number} Shape bit ({@link #shapeOf}): the text is in the unquoted
   * form. Every shape but {@link #SHAPE_DEFER} and {@link #SHAPE_NONE} has
   * it; alone, it means an identifier, a single component with no version.
   */
  static #SHAPE_UNQUOTED = 1;

  /**
   * @type {number} Shape bit ({@link #shapeOf}): the text in the unquoted
   * form has a version.
   */
  static #SHAPE_VERSIONED = 2;

  /**
   * @type {number} Shape bit ({@link #shapeOf}): the text in the unquoted
   * form has more than one component.
   */
  static #SHAPE_PREFIXED = 4;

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
   * This is the type tag syntax of the Common Fabric `labs` project, in
   * section 2.5.1 of
   * `archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md`, with
   * its size limits.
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
    const shape = (text.length <= TagSyntax.#MAX_FAST_TAG_LENGTH)
      ? TagSyntax.#shapeOf(text)
      : TagSyntax.#SHAPE_DEFER;

    return (shape === TagSyntax.#SHAPE_DEFER)
      ? TagSyntax.#TAG_TEST(text)
      : TagSyntax.#isTagShape(shape);
  }

  /**
   * Indicates whether a text is a type tag, per the syntax described in the
   * class header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a type tag.
   */
  static isTypeTag(text) {
    const shape = TagSyntax.#shapeOf(text);

    return (shape === TagSyntax.#SHAPE_DEFER)
      ? TagSyntax.#TYPE_TAG_TEST(text)
      : ((shape & TagSyntax.#SHAPE_VERSIONED) !== 0);
  }

  /**
   * Indicates whether a text is in the unquoted form described in the class
   * header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is in the unquoted form.
   */
  static isUnquoted(text) {
    const shape = TagSyntax.#shapeOf(text);

    return (shape === TagSyntax.#SHAPE_DEFER)
      ? TagSyntax.#UNQUOTED_TEST(text)
      : (shape !== TagSyntax.#SHAPE_NONE);
  }

  /**
   * Indicates whether a text may be written unquoted as a pickle tag in
   * Flan, and so in the `debug` form: a text in the unquoted form with a
   * version or with prefixes (`Tag@1`, `com.example.Draft`), that is, any but a
   * single identifier with no version (`widget`), which is written quoted.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it may be an unquoted pickle tag.
   */
  static isUnquotedPickleTag(text) {
    return TagSyntax.isUnquoted(text) && !IdentifierUtil.isIdentifier(text);
  }

  /**
   * Indicates whether a text may be written unquoted as a record key: a tag,
   * or a whole number in minimal form, per the class header.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it may be an unquoted record key.
   */
  static isUnquotedKey(text) {
    const shape = (text.length <= TagSyntax.#MAX_FAST_TAG_LENGTH)
      ? TagSyntax.#shapeOf(text)
      : TagSyntax.#SHAPE_DEFER;

    // A text the scanner decides starts with a letter or `_`, so it is not a
    // whole number, and is an unquoted key exactly when it is a tag.
    return (shape === TagSyntax.#SHAPE_DEFER)
      ? TagSyntax.#UNQUOTED_KEY_TEST(text)
      : TagSyntax.#isTagShape(shape);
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
    const shape = TagSyntax.#shapeOf(text);

    const isUnquoted = (shape === TagSyntax.#SHAPE_DEFER)
      ? TagSyntax.#UNQUOTED_TEST(text)
      : (shape !== TagSyntax.#SHAPE_NONE);

    if (isUnquoted) {
      return null;
    }

    const at   = text.indexOf('@');
    const name = (at < 0) ? text : text.slice(0, at);

    // With the name in the form, only the version can keep the text out.
    return TagSyntax.#NAME_REGEX.test(name) ? 'version' : 'name';
  }

  /**
   * Gets each predicate's result by its regex alone, without the hand scanner.
   * For the unit tests, which check that the two agree.
   *
   * @param {string} text The text.
   * @returns {{ isTag: boolean, isTypeTag: boolean, isUnquoted: boolean,
   *   isUnquotedKey: boolean }} The regexes' results.
   */
  static _testing_regexResults(text) {
    return {
      isTag:         TagSyntax.#TAG_TEST(text),
      isTypeTag:     TagSyntax.#TYPE_TAG_TEST(text),
      isUnquoted:    TagSyntax.#UNQUOTED_TEST(text),
      isUnquotedKey: TagSyntax.#UNQUOTED_KEY_TEST(text)
    };
  }

  /**
   * Indicates whether the hand scanner decides a text itself, rather than
   * deferring to the regexes. For the unit tests, which check that it does
   * where it is meant to.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff the scanner decides it.
   */
  static _testing_scannerDecides(text) {
    return TagSyntax.#shapeOf(text) !== TagSyntax.#SHAPE_DEFER;
  }

  /**
   * Indicates whether a shape that the hand scanner returned (not
   * {@link #SHAPE_DEFER}) is that of a tag: an identifier, or any text in the
   * unquoted form with a version.
   *
   * @param {number} shape The shape.
   * @returns {boolean} `true` iff it is a tag's.
   */
  static #isTagShape(shape) {
    return (shape === TagSyntax.#SHAPE_UNQUOTED)
      || ((shape & TagSyntax.#SHAPE_VERSIONED) !== 0);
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
   * The hand scanner: finds the shape of a text, in one pass over its character
   * codes, for the common texts, and otherwise defers to the regexes. The shape
   * is {@link #SHAPE_DEFER}; {@link #SHAPE_NONE}, for a text which is not in
   * any of the syntaxes; or {@link #SHAPE_UNQUOTED}, for a text in the unquoted
   * form, with {@link #SHAPE_VERSIONED} added if it has a version and {@link
   * #SHAPE_PREFIXED} if it has more than one component. From that, each
   * predicate's result follows by the rule in the class header.
   *
   * The result is exact, that is the regexes' own, by these steps:
   *
   * * A text that does not start with an ASCII letter or `_`, or is longer
   *   than {@link #MAX_FAST_LENGTH}, is deferred. So every text decided starts
   *   with a letter or `_`, which rules out the whole number of an unquoted
   *   key.
   * * {@link #SHAPE_NONE} is the result only on finding a flaw that keeps the
   *   text out of every syntax whatever the rest of it is: an empty component,
   *   a component that starts with a digit, a version that is empty or starts
   *   with `0` or has a character other than a digit, or a character that is
   *   not an ASCII letter or digit, `_`, `.`, or `@` in the name. None of them
   *   depends on a limit.
   * * Otherwise the text is a `.`-joined run of components, each an ASCII
   *   letter or `_` and then letters, digits, and `_`, with an optional `@` and
   *   a version
   *   that is a decimal integer of at least 1 with no leading zero. A text of
   *   more than {@link #MAX_FAST_COMPONENTS} components, or with more than
   *   {@link #MAX_FAST_VERSION_DIGITS} version digits, is deferred. What
   *   remains is decided, and within those bounds and {@link #MAX_FAST_LENGTH}
   *   characters, every limit of the syntaxes (on components, on a component's
   *   length, and on version digits) holds, so the bounded regexes accept it
   *   exactly as its shape indicates.
   *
   * A differential unit test checks the scanner's results against the regexes'
   * on texts near every one of these bounds.
   *
   * @param {string} text The text.
   * @returns {number} The shape.
   */
  static #shapeOf(text) {
    const length = text.length;

    if (length > TagSyntax.#MAX_FAST_LENGTH) {
      return TagSyntax.#SHAPE_DEFER;
    }

    // We test the character classes with unsigned range checks, written out
    // rather than called, which measured faster:
    // `((c | 0x20) - 0x61) >>> 0 < 26` for an ASCII letter (setting bit `0x20`
    // maps `A`-`Z` onto `a`-`z` and moves no other code into that range), and
    // `(c - 0x30) >>> 0 < 10` for a digit, with `_` (`0x5f`) compared on its
    // own. `charCodeAt()` past the end is `NaN`, which fails the letter check
    // (`NaN | 0x20` is `0x20`) and the `_` comparison but would pass the digit
    // check (`NaN >>> 0` is `0`), so we test for a digit only at an index known
    // to be in the text.
    let c = text.charCodeAt(0);

    if (((((c | 0x20) - 0x61) >>> 0) >= 26) && (c !== 0x5f)) {
      return TagSyntax.#SHAPE_DEFER;
    }

    let at         = 1;
    let components = 1;

    // The name: each component's first character has been seen; scan the
    // rest.
    for (;;) {
      for (; at < length; at++) {
        c = text.charCodeAt(at);

        if (((((c | 0x20) - 0x61) >>> 0) >= 26)
            && (((c - 0x30) >>> 0) >= 10) && (c !== 0x5f)) {
          break;
        }
      }

      if (at === length) {
        return (components === 1)
          ? TagSyntax.#SHAPE_UNQUOTED
          : (TagSyntax.#SHAPE_UNQUOTED | TagSyntax.#SHAPE_PREFIXED);
      } else if (c !== 0x2e) { // Not `.`.
        break;
      }

      // A `.`, which a component starting with a letter or `_` must follow.
      at++;
      c = text.charCodeAt(at);

      if (((((c | 0x20) - 0x61) >>> 0) >= 26) && (c !== 0x5f)) {
        return TagSyntax.#SHAPE_NONE;
      } else if (components === TagSyntax.#MAX_FAST_COMPONENTS) {
        return TagSyntax.#SHAPE_DEFER;
      }

      components++;
      at++;
    }

    if (c !== 0x40) { // Not `@`.
      return TagSyntax.#SHAPE_NONE;
    }

    // The version: a digit other than `0`, then digits, to the end.
    const versionStart = ++at;

    if ((at === length) || (((text.charCodeAt(at) - 0x31) >>> 0) >= 9)) {
      return TagSyntax.#SHAPE_NONE;
    }

    for (at++; at < length; at++) {
      if (((text.charCodeAt(at) - 0x30) >>> 0) >= 10) {
        return TagSyntax.#SHAPE_NONE;
      }
    }

    if ((length - versionStart) > TagSyntax.#MAX_FAST_VERSION_DIGITS) {
      return TagSyntax.#SHAPE_DEFER;
    }

    return (components === 1)
      ? (TagSyntax.#SHAPE_UNQUOTED | TagSyntax.#SHAPE_VERSIONED)
      : (TagSyntax.#SHAPE_UNQUOTED | TagSyntax.#SHAPE_VERSIONED
        | TagSyntax.#SHAPE_PREFIXED);
  }

  /**
   * Makes the pattern source for the tag syntax, as alternatives to be
   * grouped: a single component with an optional version, or prefixed
   * components with a required one. This is the tag syntax of the Common
   * Fabric `labs` project, in section 2.5.1 of
   * `archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md`, with
   * its size limits.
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
   * two agree on every text the first is given, so the bounds are tested only
   * on a text long enough for one of them to bind.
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
