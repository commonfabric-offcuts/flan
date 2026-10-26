import { FabrivalArgumentError } from '@this/error';


/**
 * @typedef {{ kind: 'badLength' } | { kind: 'badCharacter', char: string }
 *   | { kind: 'nonCanonical' }} Base64UrlProblem What is wrong with a string
 *   that is not valid canonical unpadded base64url.
 */


/**
 * Encoding and decoding of base64url (RFC 4648 section 5) without padding,
 * as used for hash payloads. Runtime-neutral: no `Buffer`, no `atob()`.
 */
export class Base64Url {
  //
  // Static members
  //

  /** @type {string} The alphabet, indexed by value. */
  static #ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  /** @type {Map<string, number>} Map from character to value. */
  static #VALUES = new Map([...Base64Url.#ALPHABET].map((c, i) => [c, i]));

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
    const problem = Base64Url.problemOf(text);

    switch (problem?.kind) {
      case undefined:      break;
      case 'badLength':    throw FabrivalArgumentError.base64urlBadLength();
      case 'badCharacter': throw FabrivalArgumentError.base64urlBadCharacter(problem.char);
      case 'nonCanonical': throw FabrivalArgumentError.base64urlNonCanonical();
    }

    const result = new Uint8Array(Math.floor((text.length * 6) / 8));
    let   bits   = 0;
    let   count  = 0;
    let   at     = 0;

    for (const c of text) {
      bits   = (bits << 6) | Base64Url.#VALUES.get(c);
      count += 6;

      if (count >= 8) {
        count -= 8;
        result[at++] = (bits >> count) & 0xff;
        bits &= (1 << count) - 1;
      }
    }

    return result;
  }

  /**
   * Checks whether a string is valid canonical unpadded base64url, reporting
   * the first problem found, if any. This is what {@link #decode} checks
   * before decoding; a caller that wants to report the problem in its own
   * terms (as the parser does) uses this directly.
   *
   * @param {string} text The text to check.
   * @returns {?Base64UrlProblem} `null` if `text` is valid; otherwise the
   *   problem: `kind` is `badLength` (the length is 1 more than a multiple of
   *   4), `badCharacter` (with `char`, the first character outside the
   *   alphabet), or `nonCanonical` (the final character carries non-zero
   *   leftover bits).
   */
  static problemOf(text) {
    const length = text.length;

    if ((length % 4) === 1) {
      return { kind: 'badLength' };
    }

    let bits  = 0;
    let count = 0;

    for (const c of text) {
      const value = Base64Url.#VALUES.get(c);

      if (value === undefined) {
        return { kind: 'badCharacter', char: c };
      }

      bits   = (bits << 6) | value;
      count += 6;

      if (count >= 8) {
        count -= 8;
        bits &= (1 << count) - 1;
      }
    }

    return (bits === 0) ? null : { kind: 'nonCanonical' };
  }

  /**
   * Encodes bytes as unpadded base64url.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The encoded text.
   */
  static encode(bytes) {
    const alphabet = Base64Url.#ALPHABET;
    const parts    = [];
    let   bits     = 0;
    let   count    = 0;

    for (const b of bytes) {
      bits   = (bits << 8) | b;
      count += 8;

      while (count >= 6) {
        count -= 6;
        parts.push(alphabet[(bits >> count) & 0x3f]);
        bits &= (1 << count) - 1;
      }
    }

    if (count > 0) {
      parts.push(alphabet[(bits << (6 - count)) & 0x3f]);
    }

    return parts.join('');
  }

  static {
    Object.freeze(this);
  }
}
