import { Base64Url, Base64UrlProblem } from '@this/util';

/**
 * Facts about the FVJ1 format shared by the decoder and the encoder: the tag
 * syntax, the standard types that correspond to fabrival types, and the
 * integer and base64url conventions.
 */
export class Fvj1Util {
  //
  // Static members
  //

  /** @type {string} The prefix that begins every encoded value. */
  static PREFIX = 'fvj1:';

  /**
   * @type {ReadonlyArray<string>} The standard type tags which correspond to
   * fabrival types. An instance may not carry one of these.
   */
  static STANDARD_TAGS = Object.freeze([
    'BigInt@1', 'Bytes@1', 'DurationDay@1', 'DurationNsec@1', 'EpochDay@1',
    'EpochNsec@1', 'Hash@1', 'KeyPair@1', 'RegExp@1', 'SpecialNumber@1',
    'Symbol@1', 'Unavailable@1', 'Undefined@1'
  ]);

  /**
   * @type {RegExp} Matcher for the tag syntax,
   * `(<prefix>.)*<Name>@<Version>`, as defined by section 2.5.1 of the `labs`
   * project's `docs/specs/space-model-formal-spec/1-fabric-values.md`.
   */
  static #TAG_REGEX =
    /^(?:[a-z][A-Za-z0-9]*\.)*[A-Z][A-Za-z0-9]*@[1-9][0-9]*$/;

  /**
   * Indicates whether a text is a well-formed tag: zero or more prefixes,
   * each a lowercase ASCII letter followed by ASCII letters and digits and
   * then `.`; then a name, an uppercase ASCII letter followed by ASCII
   * letters and digits; then `@` and a decimal version with no leading zero.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a tag.
   */
  static isTag(text) {
    return Fvj1Util.#TAG_REGEX.test(text);
  }

  /**
   * Checks a base64url state, padding included, reporting the first problem
   * found, if any. Padding, when present, must be what standard base64 would
   * write: enough `=` to make the length a multiple of 4; anything else is a
   * `badPadding` problem. The rest is checked as {@link Base64Url.problemOf}
   * does.
   *
   * @param {string} text The state text.
   * @returns {?Base64UrlProblem} `null` if valid; otherwise the problem.
   */
  static base64urlProblemOf(text) {
    const unpadded = Fvj1Util.unpadBase64url(text);
    const padding  = text.length - unpadded.length;

    if ((padding > 0)
        && ((padding > 2) || ((unpadded.length + padding) % 4 !== 0))) {
      return new Base64UrlProblem('badPadding');
    }

    return Base64Url.problemOf(unpadded);
  }

  /**
   * Strips the padding a decoder must accept from a base64url state. This
   * does not check anything; see {@link #base64urlProblemOf}.
   *
   * @param {string} text The state text.
   * @returns {string} The text without trailing `=`.
   */
  static unpadBase64url(text) {
    return text.replace(/=+$/, '');
  }

  static {
    Object.freeze(this);
  }
}
