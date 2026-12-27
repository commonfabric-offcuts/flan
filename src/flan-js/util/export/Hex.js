import { FlanRuntimeError } from '@this/error';

import { HostByteCodec } from '#p/HostByteCodec';
import { PortableByteCodec } from '#p/PortableByteCodec';
import { StringUtil } from '#x/StringUtil';

/**
 * Encoding and decoding of bytes as hex digits, two per byte, as the FVAL1
 * `blob` form writes them (lowercase) and reads them (either case).
 * Runtime-neutral, in the way `Base64Url` is: where the host has the
 * `Uint8Array` hex methods, a value past a small size goes through them, and
 * otherwise through plain ECMAScript, with exactly the same results.
 */
export class Hex {
  //
  // Static members
  //

  /**
   * @type {number} The shortest text that {@link #decodeElseNull} hands to the
   * host's decoder, where there is one: below this, its fixed cost per call
   * is more than the portable decoder takes.
   */
  static #HOST_DECODE_MIN = 80;

  /**
   * @type {number} The fewest bytes of a range (less than the whole of its
   * array) that {@link #encode} hands to the host's encoder, where there is
   * one: below this, making the view of the range costs more than the
   * portable encoder takes.
   */
  static #HOST_RANGE_MIN = 8;

  /**
   * Checks that bytes can be encoded, by how many there are: that the text
   * would not be longer than a string can be (`StringUtil.MAX_LENGTH`). Code
   * which would have to gather many bytes to encode them calls this first.
   *
   * @param {number} length The number of bytes.
   * @throws {FlanRuntimeError} Thrown if they cannot, as for a value that
   *   cannot be written.
   */
  static checkEncodable(length) {
    if ((length * 2) > StringUtil.MAX_LENGTH) {
      throw FlanRuntimeError.cannotWriteTooLong(StringUtil.MAX_LENGTH);
    }
  }

  /**
   * Decodes hex digits, either case, two per byte.
   *
   * @param {string} text The text to decode.
   * @returns {?Uint8Array} The decoded bytes, or `null` if `text` is not an
   *   even number of hex digits.
   */
  static decodeElseNull(text) {
    return (HostByteCodec.isAvailable
        && (text.length >= Hex.#HOST_DECODE_MIN))
      ? HostByteCodec.decodeHex(text)
      : PortableByteCodec.decodeHex(text);
  }

  /**
   * Encodes bytes, or a range of them, as lowercase hex digits.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} [start] The index of the first byte to encode. Default
   *   `0`.
   * @param {number} [end] The index just past the last. Default the end of
   *   `bytes`.
   * @returns {string} The encoded text.
   * @throws {FlanRuntimeError} Thrown if the text would be longer than a
   *   string can be (`StringUtil.MAX_LENGTH`), as a value that cannot be
   *   written.
   */
  static encode(bytes, start = 0, end = bytes.length) {
    Hex.checkEncodable(end - start);

    if (HostByteCodec.isAvailable) {
      if ((start === 0) && (end === bytes.length)) {
        return HostByteCodec.encodeHex(bytes);
      } else if ((end - start) >= Hex.#HOST_RANGE_MIN) {
        return HostByteCodec.encodeHex(bytes.subarray(start, end));
      }
    }

    return PortableByteCodec.encodeHex(bytes, start, end);
  }

  static {
    Object.freeze(this);
  }
}
