import { Base64Url, Base64UrlProblem } from '@this/util';

/**
 * Facts about the FVJ1 format shared by the decoder and the encoder: the
 * special forms, the standard types that correspond to fabrival types, and
 * the base64url conventions. The tag syntax itself is `@this/util`'s
 * `TagSyntax`, which FVAL1 shares.
 */
export class Fvj1Util {
  //
  // Static members
  //

  /** @type {string} The prefix that begins every encoded value. */
  static PREFIX = 'fvj1:';

  /**
   * @type {ReadonlyArray<string>} The names of the special forms (`/hole`,
   * `/object`, `/quote`), which are tags by the syntax but are never read as
   * instances. An instance may not carry one of these.
   */
  static SPECIAL_FORM_TAGS = Object.freeze(['hole', 'object', 'quote']);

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
