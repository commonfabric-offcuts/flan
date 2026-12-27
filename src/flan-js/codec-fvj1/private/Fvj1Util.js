import {
  StandardPickleTag, StandardQuantUnit
} from '@this/standard-pickles';
import { Base64Url, Base64UrlProblem } from '@this/util';

/**
 * Facts about the FVJ1 format shared by the decoder and the encoder: the
 * standard types, and the base64url conventions. The tag syntaxes themselves
 * are `@this/util`'s `TagSyntax`, which FVAL1 shares; the special forms
 * (`/hole`, `/object`, `/quote`) are the format's own names, not type tags,
 * so no pickle can carry one.
 */
export class Fvj1Util {
  //
  // Static members
  //

  /**
   * @type {string} The tag of the standard type of a message, which the
   * format reserves for one (section 3 of
   * `archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md`).
   */
  static MESSAGE_TAG = 'Message@1';

  /** @type {string} The prefix that begins every encoded value. */
  static PREFIX = 'fvj1:';

  /**
   * @type {Map<string, ?(StandardPickleTag|StandardQuantUnit)>} The
   * standard type tags, each mapped to what it is here, so that one lookup
   * sorts a pickle's tag: a standard pickle tag, to its description; the
   * tag of a standard quant unit, to the unit's description, since a
   * pickle may not carry one of those; and a tag which stands for another
   * of this implementation's types (`Bytes@1`, for a `blob`), to `null`,
   * since a pickle may not carry one of those either.
   */
  static STANDARD_TAGS = new Map(
    /** @type {Array<[string, ?(StandardPickleTag|StandardQuantUnit)]>} */ ([
      ...[
        'BigInt@1', 'Bytes@1', 'Hash@1', Fvj1Util.MESSAGE_TAG,
        'SpecialNumber@1', 'Symbol@1', 'Undefined@1'
      ].map((tag) => [tag, null]),
      ...StandardPickleTag.ALL.map((standard) => [standard.tag, standard]),
      ...StandardQuantUnit.ALL.map((standard) => [standard.fvj1Tag, standard])
    ]));

  /**
   * Checks a base64url state, padding included, reporting the first problem
   * found, if any. Padding, when present, must be what standard base64 would
   * write: `=` only at the end, and enough of them to make the length a
   * multiple of 4, the length counted in code points (see
   * `Base64Url.lengthOf()`). Anything else is a `badPadding` problem, which is
   * reported before any other. The rest is checked as
   * {@link Base64Url.problemOf} does.
   *
   * @param {string} text The state text.
   * @returns {?Base64UrlProblem} `null` if valid; otherwise the problem.
   */
  static base64urlProblemOf(text) {
    const unpadded = Fvj1Util.unpadBase64url(text);
    const padding  = text.length - unpadded.length;

    if (unpadded.includes('=')
        || !Fvj1Util.#isPaddingValid(Base64Url.lengthOf(unpadded), padding)) {
      return new Base64UrlProblem('badPadding');
    }

    return Base64Url.problemOf(unpadded);
  }

  /**
   * Decodes a base64url state, padding included, if it is valid, as
   * {@link #base64urlProblemOf} judges.
   *
   * @param {string} text The state text.
   * @returns {?Uint8Array} The bytes, or `null` if `text` is not valid; then
   *   {@link #base64urlProblemOf} gives the reason.
   */
  static decodeBase64url(text) {
    const unpadded = Fvj1Util.unpadBase64url(text);

    // The padding is checked against the length in UTF-16 code units, which
    // is the length in code points of every text that decodes: one where the
    // two differ does not decode whatever its padding, and
    // `base64urlProblemOf()` counts code points to say why.
    return Fvj1Util.#isPaddingValid(
      unpadded.length, text.length - unpadded.length)
      ? Base64Url.decodeElseNull(unpadded)
      : null;
  }

  /**
   * Strips the padding a decoder must accept from a base64url state. This
   * does not check anything; see {@link #base64urlProblemOf}.
   *
   * @param {string} text The state text.
   * @returns {string} The text without trailing `=`.
   */
  static unpadBase64url(text) {
    let end = text.length;

    while ((end > 0) && (text.charCodeAt(end - 1) === 0x3d)) { // `=`
      end--;
    }

    return (end === text.length) ? text : text.slice(0, end);
  }

  /**
   * Indicates whether a base64url state's padding, if any, is what standard
   * base64 would write: enough `=` to make the length a multiple of 4.
   *
   * @param {number} length The length of the text without its trailing `=`.
   * @param {number} padding How many `=` end the text.
   * @returns {boolean} `true` iff the padding is valid.
   */
  static #isPaddingValid(length, padding) {
    return (padding === 0)
      || ((padding <= 2) && (((length + padding) % 4) === 0));
  }

  static {
    Object.freeze(this);
  }
}
