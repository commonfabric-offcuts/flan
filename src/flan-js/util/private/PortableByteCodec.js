/**
 * Base64url and hex coding of bytes in plain ECMAScript, table-driven over
 * character codes, for any host: the implementation that `Base64Url`,
 * `Hex`, and `TwosComplement` use where the host has no `Uint8Array`
 * base64 and hex methods, and for values small enough that calling those
 * costs more than it saves (see `HostByteCodec`). Each decoder reports
 * text outside its syntax as `null`, and leaves the reason for its caller
 * to report.
 *
 * Based on `labs` `base/bytes/src/base64url.ts` (the Common Fabric `labs`
 * project, 0BSD): the alphabet and its reverse-lookup table, and
 * `toBase64Polyfill()`'s loop of three bytes to four digits and its
 * treatment of a final partial group. The encoders here build their text
 * through arrays of character codes rather than by appending a character at
 * a time.
 *
 * The decoders take a whole group (four base64url digits, or two hex
 * digits) per step: they look each digit up in a table, combine the group's
 * values with OR, and test the combination once to find an invalid digit
 * anywhere in the group. That technique is the one of Nick
 * Galbreath's `modp_b64` and `modp_b16` decoders, in his `stringencoders`
 * library (https://github.com/client9/stringencoders, `src/modp_b64.c` and
 * `src/modp_b16.c`; MIT license). The code here is not a port of them: they
 * read four characters as one 32-bit word and use a table per character
 * position, whose entries are already shifted into place, where this reads
 * character codes from a string and uses one table of digit values.
 */
export class PortableByteCodec {
  //
  // Static members
  //

  /**
   * @type {number} Table value of a character outside an alphabet. (First,
   * because the tables below are made with it.)
   */
  static #INVALID = 0xff;

  /** @type {string} The base64url alphabet (RFC 4648 section 5), by value. */
  static #BASE64URL_ALPHABET =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  /**
   * @type {Uint8Array} The character code of each base64url digit, by
   * value.
   */
  static #BASE64URL_CODES = Uint8Array.from(
    PortableByteCodec.#BASE64URL_ALPHABET, (c) => c.charCodeAt(0));

  /**
   * @type {Uint8Array} The value of each base64url digit, by character code,
   * for codes below 128; {@link #INVALID} for the other codes below 128.
   */
  static #BASE64URL_VALUES = PortableByteCodec.#valueTable(
    PortableByteCodec.#BASE64URL_ALPHABET);

  /**
   * @type {number} How many bytes {@link #encodeBase64url} converts at a
   * time, through one array of character codes: a multiple of 3, so that
   * only the last piece has a partial group.
   */
  static #ENCODE_PIECE = 3 * 1024;

  /**
   * @type {ReadonlyArray<string>} The two lowercase hex digits of each byte
   * value.
   */
  static #HEX_PAIRS = Object.freeze(Array.from(
    { length: 256 }, (_unused, b) => b.toString(16).padStart(2, '0')));

  /**
   * @type {Uint8Array} The character codes of the two lowercase hex digits
   * of each byte value: those of byte `b` at `2 * b` and `2 * b + 1`.
   */
  static #HEX_CODES = Uint8Array.from(
    { length: 512 },
    (_unused, i) => PortableByteCodec.#HEX_PAIRS[i >> 1].charCodeAt(i & 1));

  /**
   * @type {number} The fewest bytes {@link #encodeHex} converts through
   * arrays of character codes; below this, appending each byte's digits
   * with `+` is faster.
   */
  static #HEX_CODES_MIN = 256;

  /**
   * @type {Uint8Array} The value of each hex digit, either case, by
   * character code, for codes below 128; {@link #INVALID} for the other
   * codes below 128.
   */
  static #HEX_VALUES = PortableByteCodec.#valueTable(
    '0123456789abcdef', '0123456789ABCDEF');

  /**
   * Decodes canonical unpadded base64url (RFC 4648 section 5): no padding,
   * no whitespace, a length that is not 1 more than a multiple of 4, and
   * zero bits past the last whole byte.
   *
   * @param {string} text The text.
   * @returns {?Uint8Array} The bytes, or `null` if `text` is not canonical
   *   unpadded base64url.
   */
  static decodeBase64url(text) {
    const length = text.length;
    const rest   = length & 3;

    if (rest === 1) {
      return null;
    }

    const values = PortableByteCodec.#BASE64URL_VALUES;
    const result = new Uint8Array((length * 3) >>> 2);
    const whole  = length - rest;
    let   at     = 0;
    let   i      = 0;

    // Four digits (24 bits, three bytes) at a time, with one validity test
    // for the group, as `modp_b64` does (see the class header). A code of
    // 128 or more reads as `undefined` from the table, so we check codes
    // along with values.
    for (; i < whole; i += 4) {
      const c0 = text.charCodeAt(i);
      const c1 = text.charCodeAt(i + 1);
      const c2 = text.charCodeAt(i + 2);
      const c3 = text.charCodeAt(i + 3);
      const v0 = values[c0];
      const v1 = values[c1];
      const v2 = values[c2];
      const v3 = values[c3];

      if ((((c0 | c1 | c2 | c3) >> 7) | ((v0 | v1 | v2 | v3) >> 6)) !== 0) {
        return null;
      }

      const bits = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;

      result[at]     = bits >> 16;
      result[at + 1] = bits >> 8;
      result[at + 2] = bits;
      at += 3;
    }

    if (rest !== 0) {
      // A final group of two digits (one byte, and four bits that must be
      // zero) or three (two bytes, and two bits that must be zero).
      const c0 = text.charCodeAt(i);
      const c1 = text.charCodeAt(i + 1);
      const c2 = (rest === 3) ? text.charCodeAt(i + 2) : 0x41; // `A`
      const v0 = values[c0];
      const v1 = values[c1];
      const v2 = values[c2];

      if ((((c0 | c1 | c2) >> 7) | ((v0 | v1 | v2) >> 6)) !== 0) {
        return null;
      }

      const bits = (v0 << 12) | (v1 << 6) | v2;

      if (rest === 2) {
        // The four bits of the second digit past the byte.
        if ((bits & 0x3c0) !== 0) {
          return null;
        }
        result[at] = bits >> 10;
      } else {
        if ((bits & 0x3) !== 0) {
          return null;
        }
        result[at]     = bits >> 10;
        result[at + 1] = bits >> 2;
      }
    }

    return result;
  }

  /**
   * Decodes hex digits, either case, two per byte.
   *
   * @param {string} text The text.
   * @returns {?Uint8Array} The bytes, or `null` if `text` is not an even
   *   number of hex digits.
   */
  static decodeHex(text) {
    const length = text.length;

    if ((length & 1) !== 0) {
      return null;
    }

    const values = PortableByteCodec.#HEX_VALUES;
    const result = new Uint8Array(length >> 1);

    // Two digits at a time, with one validity test for the pair, as
    // `modp_b16` does (see the class header). As in `decodeBase64url()`,
    // we check codes of 128 or more along with values.
    for (let at = 0, i = 0; i < length; at++, i += 2) {
      const c0 = text.charCodeAt(i);
      const c1 = text.charCodeAt(i + 1);
      const v0 = values[c0];
      const v1 = values[c1];

      if ((((c0 | c1) >> 7) | ((v0 | v1) >> 4)) !== 0) {
        return null;
      }

      result[at] = (v0 << 4) | v1;
    }

    return result;
  }

  /**
   * Encodes bytes as unpadded base64url.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The text.
   */
  static encodeBase64url(bytes) {
    const piece  = PortableByteCodec.#ENCODE_PIECE;
    const length = bytes.length;

    if (length <= piece) {
      return PortableByteCodec.#base64urlPiece(bytes, 0, length);
    }

    const parts = [];

    for (let at = 0; at < length; at += piece) {
      parts.push(PortableByteCodec.#base64urlPiece(
        bytes, at, Math.min(at + piece, length)));
    }

    return parts.join('');
  }

  /**
   * Encodes bytes, or a range of them, as lowercase hex, two digits per byte.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} [start] The index of the first byte to encode. Default
   *   `0`.
   * @param {number} [end] The index just past the last. Default the end of
   *   `bytes`.
   * @returns {string} The text.
   */
  static encodeHex(bytes, start = 0, end = bytes.length) {
    if ((end - start) < PortableByteCodec.#HEX_CODES_MIN) {
      const pairs  = PortableByteCodec.#HEX_PAIRS;
      let   result = '';

      for (let i = start; i < end; i++) {
        result += pairs[bytes[i]];
      }

      return result;
    }

    const piece = PortableByteCodec.#ENCODE_PIECE;
    const parts = [];

    for (let at = start; at < end; at += piece) {
      parts.push(PortableByteCodec.#hexPiece(
        bytes, at, Math.min(at + piece, end)));
    }

    return parts.join('');
  }

  /**
   * Encodes a range of bytes as unpadded base64url, through one array of
   * character codes. Only the range's end may be within a group.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} start The index of the first byte.
   * @param {number} end The index just past the last.
   * @returns {string} The text.
   */
  static #base64urlPiece(bytes, start, end) {
    const digits = PortableByteCodec.#BASE64URL_CODES;
    const rest   = (end - start) % 3;
    const whole  = end - rest;
    // A plain array, because `String.fromCharCode.apply()` is fastest with
    // one.
    const codes  = new Array(Math.ceil(((end - start) * 4) / 3));
    let   at     = 0;
    let   i      = start;

    for (; i < whole; i += 3) {
      const bits = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];

      codes[at]     = digits[bits >> 18];
      codes[at + 1] = digits[(bits >> 12) & 0x3f];
      codes[at + 2] = digits[(bits >> 6) & 0x3f];
      codes[at + 3] = digits[bits & 0x3f];
      at += 4;
    }

    if (rest === 1) {
      const b0 = bytes[i];

      codes[at]     = digits[b0 >> 2];
      codes[at + 1] = digits[(b0 & 0x03) << 4];
    } else if (rest === 2) {
      const bits = (bytes[i] << 8) | bytes[i + 1];

      codes[at]     = digits[bits >> 10];
      codes[at + 1] = digits[(bits >> 4) & 0x3f];
      codes[at + 2] = digits[(bits << 2) & 0x3f];
    }

    return String.fromCharCode.apply(null, codes);
  }

  /**
   * Encodes a range of bytes as lowercase hex, through one array of
   * character codes.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} start The index of the first byte.
   * @param {number} end The index just past the last.
   * @returns {string} The text.
   */
  static #hexPiece(bytes, start, end) {
    const hexCodes = PortableByteCodec.#HEX_CODES;
    // A plain array, as in `#base64urlPiece()`.
    const codes    = new Array((end - start) * 2);

    for (let at = 0, i = start; i < end; at += 2, i++) {
      const code = bytes[i] << 1;

      codes[at]     = hexCodes[code];
      codes[at + 1] = hexCodes[code + 1];
    }

    return String.fromCharCode.apply(null, codes);
  }

  /**
   * Makes a table of the value of each character of one or more alphabets,
   * by character code, for codes below 128: each character's value is its
   * index in its alphabet, and a character which is not in any of them is
   * {@link #INVALID}.
   *
   * @param {...string} alphabets The alphabets, ASCII.
   * @returns {Uint8Array} The table.
   */
  static #valueTable(...alphabets) {
    const result = new Uint8Array(128).fill(PortableByteCodec.#INVALID);

    for (const alphabet of alphabets) {
      for (let i = 0; i < alphabet.length; i++) {
        result[alphabet.charCodeAt(i)] = i;
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
