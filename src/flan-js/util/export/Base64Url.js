import { FlanArgError, FlanRuntimeError } from '@this/error';

import { HostByteCodec } from '#p/HostByteCodec';
import { PortableByteCodec } from '#p/PortableByteCodec';
import { Base64UrlProblem } from '#x/Base64UrlProblem';
import { StringUtil } from '#x/StringUtil';

/**
 * Encoding and decoding of base64url (RFC 4648 section 5) without padding,
 * as used for hash payloads and FVJ1 states. Runtime-neutral: where the host
 * has the `Uint8Array` base64 methods, a value past a small size goes
 * through them (`HostByteCodec`); otherwise, and for small values, through
 * plain ECMAScript (`PortableByteCodec`). Both give exactly the same results.
 * The class's shape (static `decode()` and `encode()`) is based on
 * `lactoserv`'s `src/net-util/export/Base64Url.js`
 * (<https://github.com/danfuzz/lactoserv>, Apache-2.0); the validation rules
 * follow RFC 4648 section 5 and the `labs` FVJ1 base64url convention.
 */
export class Base64Url {
  //
  // Static members
  //

  /**
   * @type {Uint8Array} Whether each character code below 128 is a base64url
   * digit (`1`) or not (`0`).
   */
  static #IS_DIGIT = Uint8Array.from(
    { length: 128 },
    (_unused, c) => (/[-0-9A-Z_a-z]/.test(String.fromCharCode(c)) ? 1 : 0));

  /**
   * @type {number} The shortest text that {@link #decode} hands to the host's
   * decoder, where there is one: below this, its fixed cost per call is more
   * than the portable decoder takes.
   */
  static #HOST_DECODE_MIN = 128;

  /**
   * @type {number} The fewest bytes that {@link #encode} hands to the host's
   * encoder, where there is one, by the same measure.
   */
  static #HOST_ENCODE_MIN = 24;

  /**
   * Checks that bytes can be encoded, by how many there are: that the text
   * would not be longer than a string can be (`StringUtil.MAX_LENGTH`). What
   * would have to gather many bytes to encode them asks this first.
   *
   * @param {number} length The number of bytes.
   * @throws {FlanRuntimeError} Thrown if they cannot, as for a value that
   *   cannot be written.
   */
  static checkEncodable(length) {
    if (Math.ceil((length * 4) / 3) > StringUtil.MAX_LENGTH) {
      throw FlanRuntimeError.cannotWriteTooLong(StringUtil.MAX_LENGTH);
    }
  }

  /**
   * Decodes a base64url string. Padding is not allowed, and the encoding must
   * be canonical: any leftover bits in the final character must be zero.
   *
   * @param {string} text The text to decode.
   * @returns {Uint8Array} The decoded bytes.
   * @throws {FlanArgError} Thrown if `text` is not valid canonical
   *   unpadded base64url. Use {@link #problemOf} to find out why without
   *   throwing.
   */
  static decode(text) {
    const result = Base64Url.decodeElseNull(text);

    if (result === null) {
      throw /** @type {Base64UrlProblem} */ (Base64Url.problemOf(text))
        .toArgError();
    }

    return result;
  }

  /**
   * Decodes whole groups of base64url digits into an array at an offset:
   * text known to be groups of four base64url digits, which always decode,
   * three bytes per group. This is for a caller that decodes a long text a
   * piece at a time, into a buffer of its own, which then holds the bytes
   * with no copy of them made.
   *
   * @param {string} text The text, a multiple of four base64url digits.
   * @param {Uint8Array} target Where the bytes go.
   * @param {number} offset The index in `target` of the first byte, with
   *   room after it for them all.
   * @returns {number} How many bytes were decoded.
   */
  static decodeGroupsInto(text, target, offset) {
    if (HostByteCodec.isIntoAvailable
        && (text.length >= Base64Url.#HOST_DECODE_MIN)) {
      return HostByteCodec.decodeBase64urlGroupsInto(
        text, target.subarray(offset));
    }

    const bytes = /** @type {Uint8Array} */
      (PortableByteCodec.decodeBase64url(text));

    target.set(bytes, offset);

    return bytes.length;
  }

  /**
   * Decodes a base64url string if it is valid canonical unpadded base64url,
   * as {@link #decode} does, without saying what is wrong if it is not. A
   * caller that reports the problem in its own terms (as the parser does)
   * calls this, and then {@link #problemOf} only on `null`.
   *
   * @param {string} text The text to decode.
   * @returns {?Uint8Array} The decoded bytes, or `null` if `text` is not
   *   valid.
   */
  static decodeElseNull(text) {
    return (HostByteCodec.isAvailable
        && (text.length >= Base64Url.#HOST_DECODE_MIN))
      ? HostByteCodec.decodeBase64url(text)
      : PortableByteCodec.decodeBase64url(text);
  }

  /**
   * Gets the length of a text as the rules of base64url count it: in code
   * points, a lone surrogate counting as one, as a string's length is
   * counted. That is its count of UTF-16 code units unless it holds a
   * character outside the Basic Multilingual Plane, which no valid text does;
   * so only what says why a text is not valid needs this, and a decoder does
   * not.
   *
   * @param {string} text The text.
   * @returns {number} Its length, in code points.
   */
  static lengthOf(text) {
    const length = text.length;
    let   pairs  = 0;

    for (let i = 0; i < (length - 1); i++) {
      const c = text.charCodeAt(i);

      if ((c >= 0xd800) && (c <= 0xdbff)) {
        const next = text.charCodeAt(i + 1);

        if ((next >= 0xdc00) && (next <= 0xdfff)) {
          // A surrogate pair, one code point.
          pairs++;
          i++;
        }
      }
    }

    return length - pairs;
  }

  /**
   * Checks whether a string is valid canonical unpadded base64url, reporting
   * the first problem found, if any, in this order: the length, counted in
   * code points (see {@link #lengthOf}), then the first character outside the
   * alphabet, and then the leftover bits. This is what {@link #decode} reports
   * when it throws; a caller that reports the problem in its own terms (as
   * the parser does) uses this directly, once the text has failed to decode.
   *
   * @param {string} text The text to check.
   * @returns {?Base64UrlProblem} `null` if `text` is valid; otherwise the
   *   problem, of kind `badLength`, `badCharacter` (with the first character
   *   outside the alphabet), or `nonCanonical`.
   */
  static problemOf(text) {
    if ((Base64Url.lengthOf(text) % 4) === 1) {
      return new Base64UrlProblem('badLength');
    }

    const length  = text.length;
    const isDigit = Base64Url.#IS_DIGIT;

    for (let i = 0; i < length; i++) {
      const c = text.charCodeAt(i);

      if ((c >= 128) || (isDigit[c] === 0)) {
        // The whole character: both halves of a surrogate pair.
        const char = String.fromCodePoint(
          /** @type {number} */ (text.codePointAt(i)));

        return new Base64UrlProblem('badCharacter', char);
      }
    }

    return (PortableByteCodec.decodeBase64url(text) === null)
      ? new Base64UrlProblem('nonCanonical')
      : null;
  }

  /**
   * Encodes bytes as unpadded base64url.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The encoded text.
   * @throws {FlanRuntimeError} Thrown if the text would be longer than a
   *   string can be (`StringUtil.MAX_LENGTH`), as a value that cannot be
   *   written.
   */
  static encode(bytes) {
    Base64Url.checkEncodable(bytes.length);

    return (HostByteCodec.isAvailable
        && (bytes.length >= Base64Url.#HOST_ENCODE_MIN))
      ? HostByteCodec.encodeBase64url(bytes)
      : PortableByteCodec.encodeBase64url(bytes);
  }

  static {
    Object.freeze(this);
  }
}
