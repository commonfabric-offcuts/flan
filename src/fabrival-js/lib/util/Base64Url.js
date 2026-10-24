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
   * @throws {Error} Thrown if `text` is not valid canonical unpadded base64url.
   *   The message says why, and is suitable for wrapping in a syntax error.
   */
  static decode(text) {
    const length = text.length;

    if ((length % 4) === 1) {
      throw new Error('Invalid base64url length.');
    }

    const result = new Uint8Array(Math.floor((length * 6) / 8));
    let   bits   = 0;
    let   count  = 0;
    let   at     = 0;

    for (const c of text) {
      const value = Base64Url.#VALUES.get(c);

      if (value === undefined) {
        throw new Error(`Invalid base64url character: \`${c}\`.`);
      }

      bits   = (bits << 6) | value;
      count += 6;

      if (count >= 8) {
        count -= 8;
        result[at++] = (bits >> count) & 0xff;
        bits &= (1 << count) - 1;
      }
    }

    if (bits !== 0) {
      throw new Error('Non-canonical base64url: leftover bits are not zero.');
    }

    return result;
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
