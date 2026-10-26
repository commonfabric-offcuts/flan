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

  /** @type {RegExp} Matcher for the tag syntax. */
  static #TAG_REGEX = /^[A-Z][A-Za-z0-9]*@[1-9][0-9]*$/;

  /**
   * Converts a `bigint` to its minimal two's-complement big-endian bytes.
   *
   * @param {bigint} n The integer.
   * @returns {Uint8Array} The bytes, at least one.
   */
  static bytesFromBigint(n) {
    const negative  = n < 0n;
    const magnitude = negative ? (-n - 1n) : n;
    const bitLength = (magnitude === 0n) ? 0 : magnitude.toString(2).length;
    const byteCount = Math.floor(bitLength / 8) + 1;
    const result    = new Uint8Array(byteCount);
    let   value     = negative ? ((1n << BigInt(byteCount * 8)) + n) : n;

    for (let i = byteCount - 1; i >= 0; i--) {
      result[i] = Number(value & 0xffn);
      value >>= 8n;
    }

    return result;
  }

  /**
   * Converts minimal two's-complement big-endian bytes to a `bigint`. The
   * caller checks minimality with {@link #isMinimalInteger} first.
   *
   * @param {Uint8Array} bytes The bytes, at least one.
   * @returns {bigint} The integer.
   */
  static bigintFromBytes(bytes) {
    let value = 0n;

    for (const b of bytes) {
      value = (value << 8n) | BigInt(b);
    }

    if ((bytes[0] & 0x80) !== 0) {
      value -= 1n << BigInt(bytes.length * 8);
    }

    return value;
  }

  /**
   * Indicates whether a text is a well-formed tag: an uppercase ASCII letter
   * followed by ASCII letters and digits, `@`, and a decimal version with no
   * leading zero.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is a tag.
   */
  static isTag(text) {
    return Fvj1Util.#TAG_REGEX.test(text);
  }

  /**
   * Indicates whether two's-complement bytes are minimal: non-empty, and with
   * no leading `0x00` or `0xff` byte that the sign does not need.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {boolean} `true` iff minimal.
   */
  static isMinimalInteger(bytes) {
    if (bytes.length === 0) {
      return false;
    } else if (bytes.length === 1) {
      return true;
    }

    const first  = bytes[0];
    const second = bytes[1];

    if (first === 0x00) {
      return (second & 0x80) !== 0;
    } else if (first === 0xff) {
      return (second & 0x80) === 0;
    }

    return true;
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
