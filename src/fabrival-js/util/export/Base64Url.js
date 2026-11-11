import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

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
 * (<https://github.com/danfuzz/lactoserv>); the validation rules follow RFC
 * 4648 section 5 and the `labs` FVJ1 base64url convention.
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
   * Decodes a base64url string. Padding is not allowed, and the encoding must
   * be canonical: any leftover bits in the final character must be zero.
   *
   * @param {string} text The text to decode.
   * @returns {Uint8Array} The decoded bytes.
   * @throws {FabrivalArgumentError} Thrown if `text` is not valid canonical
   *   unpadded base64url. Use {@link #problemOf} to find out why without
   *   throwing.
   */
  static decode(text) {
    const result = Base64Url.decodeOrNull(text);

    if (result === null) {
      throw /** @type {Base64UrlProblem} */ (Base64Url.problemOf(text))
        .toArgumentError();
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
  static decodeOrNull(text) {
    return (HostByteCodec.isAvailable
        && (text.length >= Base64Url.#HOST_DECODE_MIN))
      ? HostByteCodec.decodeBase64url(text)
      : PortableByteCodec.decodeBase64url(text);
  }

  /**
   * Checks whether a string is valid canonical unpadded base64url, reporting
   * the first problem found, if any. This is what {@link #decode} reports
   * when it throws; a caller that wants to report the problem in its own
   * terms (as the parser does) uses this directly.
   *
   * @param {string} text The text to check.
   * @returns {?Base64UrlProblem} `null` if `text` is valid; otherwise the
   *   problem, of kind `badLength`, `badCharacter` (with the first character
   *   outside the alphabet), or `nonCanonical`.
   */
  static problemOf(text) {
    const length = text.length;

    if ((length % 4) === 1) {
      return new Base64UrlProblem('badLength');
    }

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
   * @throws {FabrivalRuntimeError} Thrown if the text would be longer than a
   *   string can be (`StringUtil.MAX_LENGTH`), as a value that cannot be
   *   written.
   */
  static encode(bytes) {
    if (Math.ceil((bytes.length * 4) / 3) > StringUtil.MAX_LENGTH) {
      throw FabrivalRuntimeError.cannotWriteTooLong(StringUtil.MAX_LENGTH);
    }

    return (HostByteCodec.isAvailable
        && (bytes.length >= Base64Url.#HOST_ENCODE_MIN))
      ? HostByteCodec.encodeBase64url(bytes)
      : PortableByteCodec.encodeBase64url(bytes);
  }

  static {
    Object.freeze(this);
  }
}
