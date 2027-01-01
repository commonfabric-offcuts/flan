/**
 * Base64url and hex coding of bytes through the host's `Uint8Array` methods
 * (`Uint8Array.fromBase64()`, `Uint8Array.fromHex()`, and
 * `toBase64()` and `toHex()` on an instance; ECMAScript 2026), available
 * where {@link HostByteCodec.isAvailable}. Each method takes and gives what
 * the same method of `PortableByteCodec` does, exactly: the host's decoders
 * are more lenient than the syntax (base64 padding and ASCII whitespace,
 * and nonzero bits past the last whole byte), so we check what they accept
 * against the strict rule.
 *
 * The base64url decoder is based on `labs` `base/bytes/src/base64url.ts` (the
 * Common Fabric `labs` project, 0BSD), `fromBase64url()` and
 * `hasNonzeroTrailingBits()`: the host's decoder, then a check of the final
 * digit's spare bits. Where `labs` finds whitespace by a scan of the text and
 * throws, and accepts padding, this finds both by the decoded length and
 * returns `null`.
 */
export class HostByteCodec {
  //
  // Static members
  //

  /**
   * @type {*} `Uint8Array`, typed loosely, since the methods used here are
   * newer than the typechecker's library declarations.
   */
  static #Uint8Array = Uint8Array;

  /**
   * @type {boolean} Whether the host has all four methods. They come from
   * one proposal, and hosts have shipped them together.
   */
  static #AVAILABLE =
    (typeof HostByteCodec.#Uint8Array.fromBase64 === 'function')
    && (typeof HostByteCodec.#Uint8Array.fromHex === 'function')
    && (typeof HostByteCodec.#Uint8Array.prototype.toBase64 === 'function')
    && (typeof HostByteCodec.#Uint8Array.prototype.toHex === 'function');

  /**
   * @type {boolean} Whether the host has `setFromBase64()` on an instance,
   * which decodes into an existing array, for
   * {@link #decodeBase64urlGroupsInto}. (It comes from the same proposal as
   * the four methods, and hosts have shipped them together.)
   */
  static #INTO_AVAILABLE = HostByteCodec.#AVAILABLE
    && (typeof HostByteCodec.#Uint8Array.prototype.setFromBase64
      === 'function');

  /** @type {object} Options for `Uint8Array.fromBase64()`. */
  static #DECODE_OPTIONS = Object.freeze({ alphabet: 'base64url' });

  /** @type {object} Options for `toBase64()`. */
  static #ENCODE_OPTIONS =
    Object.freeze({ alphabet: 'base64url', omitPadding: true });

  /**
   * @type {Uint8Array} The value of each base64url digit, by character code,
   * for codes below 128 (the digits being known valid where it is read).
   */
  static #BASE64URL_VALUES = Uint8Array.from(
    { length: 128 },
    (_unused, c) => Math.max(0,
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
        .indexOf(String.fromCharCode(c))));

  /** @returns {boolean} Whether this implementation can be used here. */
  static get isAvailable() {
    return HostByteCodec.#AVAILABLE;
  }

  /**
   * @returns {boolean} Whether {@link #decodeBase64urlGroupsInto} can be
   * used here.
   */
  static get isIntoAvailable() {
    return HostByteCodec.#INTO_AVAILABLE;
  }

  /**
   * Decodes canonical unpadded base64url, as
   * `PortableByteCodec.decodeBase64url()` does.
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

    let result;

    try {
      result = HostByteCodec.#Uint8Array.fromBase64(
        text, HostByteCodec.#DECODE_OPTIONS);
    } catch {
      return null;
    }

    // The host skips whitespace and padding. Of the lengths that are not 1
    // more than a multiple of 4, each decodes to a different number of
    // bytes, so the expected count means that every character was a digit.
    if (result.length !== ((length * 3) >>> 2)) {
      return null;
    }

    // The host ignores the bits of the final digit past the last whole byte,
    // four of them after a final group of two digits, and two after one of
    // three.
    if (rest !== 0) {
      const values = HostByteCodec.#BASE64URL_VALUES;
      const last   = values[text.charCodeAt(length - 1)];

      if ((last & ((rest === 2) ? 0x0f : 0x03)) !== 0) {
        return null;
      }
    }

    return result;
  }

  /**
   * Decodes whole groups of base64url digits into an array, where
   * {@link #isIntoAvailable}: text known to be groups of four base64url
   * digits, which always decode, three bytes per group.
   *
   * @param {string} text The text.
   * @param {Uint8Array} target Where the bytes go, from its start, with room
   *   for them all.
   * @returns {number} How many bytes were decoded.
   */
  static decodeBase64urlGroupsInto(text, target) {
    return HostByteCodec.#hostView(target).setFromBase64(
      text, HostByteCodec.#DECODE_OPTIONS).written;
  }

  /**
   * Decodes hex digits, either case, two per byte, as
   * `PortableByteCodec.decodeHex()` does.
   *
   * @param {string} text The text.
   * @returns {?Uint8Array} The bytes, or `null` if `text` is not an even
   *   number of hex digits.
   */
  static decodeHex(text) {
    // The host's decoder takes exactly that syntax.
    try {
      return HostByteCodec.#Uint8Array.fromHex(text);
    } catch {
      return null;
    }
  }

  /**
   * Encodes bytes as unpadded base64url.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The text.
   */
  static encodeBase64url(bytes) {
    return HostByteCodec.#hostView(bytes).toBase64(
      HostByteCodec.#ENCODE_OPTIONS);
  }

  /**
   * Encodes bytes as lowercase hex, two digits per byte.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The text.
   */
  static encodeHex(bytes) {
    return HostByteCodec.#hostView(bytes).toHex();
  }

  /**
   * Gets bytes typed loosely, as {@link #Uint8Array} is.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {*} The same bytes.
   */
  static #hostView(bytes) {
    return bytes;
  }

  static {
    Object.freeze(this);
  }
}
