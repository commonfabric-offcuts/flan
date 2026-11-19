import { FabrivalArgumentError } from '@this/error';

import { HostByteCodec } from '#p/HostByteCodec';
import { Hex } from '#x/Hex';

/**
 * Conversion between `bigint`s and their minimal two's-complement big-endian
 * byte form, the form in which the FVJ1 encoding and the `fid1` hash byte
 * stream both carry integers. Minimal means the fewest bytes that hold the
 * value with its sign: `0n` is `00`, `127n` is `7f`, `128n` is `00 80`,
 * `-1n` is `ff`, `-128n` is `80`, and `-129n` is `ff 7f`.
 *
 * Based on `labs` `base/bytes/src/bigint-uint8-direct.ts`,
 * `bigint-uint8-hex-string.ts`, and `bigint-shared-impl.ts` (the Common
 * Fabric `labs` project): a value of up to 8 bytes goes through `number`s
 * or a 64-bit `DataView` field, a mid-sized one through a loop over 64-bit
 * pieces, and a large one through hex digits, which the host's `Uint8Array`
 * hex methods convert fast where there are some (see {@link Hex}); a
 * negative value's bytes are the complement of those of `~value`, which is
 * non-negative. Each private method's doc comment names what it is based
 * on. Reading a large negative value as the signed reinterpretation of its
 * unsigned one (`BigInt.asIntN()`) is this class's own.
 */
export class TwosComplement {
  //
  // Static members
  //

  /**
   * @type {Uint8Array} An 8-byte scratch buffer, for {@link #fromInt64}.
   */
  static #INT64_BYTES = new Uint8Array(8);

  /** @type {DataView} A view of {@link #INT64_BYTES}. */
  static #INT64_VIEW = new DataView(TwosComplement.#INT64_BYTES.buffer);

  /**
   * @type {number} The most bytes that {@link #toBigint} converts by a loop
   * over 64-bit pieces rather than through hex digits: about where the hex
   * digits become the faster way, which is much sooner with the host's hex
   * encoder than without it.
   */
  static #PIECE_LOOP_MAX = HostByteCodec.isAvailable ? 32 : 256;

  /**
   * Converts a `bigint` to its minimal two's-complement big-endian bytes.
   *
   * @param {bigint} n The integer.
   * @returns {Uint8Array} The bytes, at least one.
   */
  static fromBigint(n) {
    if (typeof n !== 'bigint') {
      throw FabrivalArgumentError.mustBe('n', 'bigint');
    }

    if ((n >= -0x8000_0000n) && (n <= 0x7fff_ffffn)) {
      return TwosComplement.#fromInt32(Number(n));
    } else if ((n >= -0x8000_0000_0000_0000n)
        && (n <= 0x7fff_ffff_ffff_ffffn)) {
      return TwosComplement.#fromInt64(n);
    }

    // Through hex digits: those of the magnitude for a non-negative `n`, or
    // of `~n` for a negative one, complemented byte by byte after.
    //
    // A limit of the language, as of ECMAScript 2026 and Node 26 (V8 14.6):
    // there is no conversion from a `bigint` to bytes, so the digits are
    // made as a string first, which costs about 2 bytes of heap per byte of
    // the value while both exist, and is about 60% of the time of hashing a
    // 16 MiB `int`. Splitting the value with shifts instead copies it at
    // every split, and the callers need the byte count before the first
    // byte, which only the digits give cheaply. Should the language gain
    // such a conversion (or a bit-length query), this is the place for it.
    const negative = n < 0n;
    const bytes    = /** @type {Uint8Array} */ (Hex.decodeElseNull(
      TwosComplement.#hexOfMagnitude(negative ? ~n : n)));

    if (negative) {
      TwosComplement.#complement(bytes);
    }

    return bytes;
  }

  /**
   * Converts two's-complement big-endian bytes to a `bigint`. The bytes need
   * not be minimal; a caller that requires minimality checks it with
   * {@link TwosComplement.isMinimal} first.
   *
   * @param {Uint8Array} bytes The bytes, at least one.
   * @returns {bigint} The integer.
   */
  static toBigint(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('bytes', 'Uint8Array');
    } else if (bytes.length === 0) {
      throw FabrivalArgumentError.mustBeNonEmpty('bytes');
    }

    const length   = bytes.length;
    const negative = (bytes[0] & 0x80) !== 0;

    if (length <= 8) {
      return TwosComplement.#toBigintSmall(bytes);
    } else if (length <= TwosComplement.#PIECE_LOOP_MAX) {
      return TwosComplement.#toBigintByPieces(bytes, negative);
    }

    // Through hex digits, a linear conversion: the unsigned value, then
    // reinterpreted as signed, in as many bits as there are.
    //
    // A limit of the language, as of ECMAScript 2026 and Node 26 (V8 14.6):
    // a `bigint` is made from bytes only by way of a flat string of digits,
    // so two copies of the digits exist at once (reading a 64 MB FVJ1
    // `BigInt@1` peaks at 704 to 800 MiB). Six other routes measured no
    // better (2026-11), and `labs` takes this one too. Should the language
    // gain a conversion from bytes, this is the place for it.
    const unsigned = BigInt(`0x${Hex.encode(bytes)}`);

    return negative ? BigInt.asIntN(length * 8, unsigned) : unsigned;
  }

  /**
   * Indicates whether two's-complement bytes are minimal: non-empty, and with
   * no leading `0x00` or `0xff` byte that the sign does not need.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {boolean} `true` iff minimal.
   */
  static isMinimal(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('bytes', 'Uint8Array');
    } else if (bytes.length === 0) {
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
   * Complements bytes in place. Past a small size, four at a time through
   * a `Uint32Array` view, which needs the bytes to start on a 4-byte
   * boundary of their buffer. Based on `labs` `bigintToMtcHex()`, which
   * measured the view to be faster from about 128 bytes.
   *
   * @param {Uint8Array} bytes The bytes.
   */
  static #complement(bytes) {
    const length = bytes.length;
    let   i      = 0;

    if ((length >= 128) && ((bytes.byteOffset & 3) === 0)) {
      const words =
        new Uint32Array(bytes.buffer, bytes.byteOffset, length >> 2);

      for (let w = 0; w < words.length; w++) {
        words[w] = ~words[w];
      }

      i = words.length * 4;
    }

    for (; i < length; i++) {
      bytes[i] = ~bytes[i];
    }
  }

  /**
   * Makes the minimal bytes of a value in the 32-bit signed range, from one
   * `number`, as `labs` `bigintToMtcDirect()` does.
   *
   * @param {number} n The value, an integer in the range `-2^31` through
   *   `2^31 - 1`.
   * @returns {Uint8Array} The bytes, one to four.
   */
  static #fromInt32(n) {
    // The fewest bytes whose top bit is the sign.
    let count = 4;

    if ((n >= -0x80) && (n <= 0x7f)) {
      count = 1;
    } else if ((n >= -0x8000) && (n <= 0x7fff)) {
      count = 2;
    } else if ((n >= -0x80_0000) && (n <= 0x7f_ffff)) {
      count = 3;
    }

    const result = new Uint8Array(count);

    // A `Uint8Array` keeps the low 8 bits of what is stored.
    for (let i = count - 1, shift = 0; i >= 0; i--, shift += 8) {
      result[i] = n >> shift;
    }

    return result;
  }

  /**
   * Makes the minimal bytes of a value in the 64-bit signed range but not the
   * 32-bit one: the 8 bytes of a 64-bit field, without the leading bytes
   * that only repeat the sign. Based on `labs` `encode5To8Bytes()`.
   *
   * @param {bigint} n The value.
   * @returns {Uint8Array} The bytes, five to eight.
   */
  static #fromInt64(n) {
    const bytes = TwosComplement.#INT64_BYTES;
    const skip  = (n < 0n) ? 0xff : 0x00;

    TwosComplement.#INT64_VIEW.setBigInt64(0, n); // Big-endian.

    // The value is outside the 32-bit range, so a byte other than `skip` is
    // among the first five.
    let at = 0;

    while (bytes[at] === skip) {
      at++;
    }

    // Keep one more byte if the first kept one's top bit is not the sign.
    if ((bytes[at] & 0x80) !== (skip & 0x80)) {
      at--;
    }

    return bytes.slice(at);
  }

  /**
   * Gets the hex digits of a non-negative value's minimal two's-complement
   * bytes: an even number of them, starting with a digit below `8`. Based on
   * `labs` `hexStringFromPositiveValue()`.
   *
   * @param {bigint} magnitude The value, non-negative.
   * @returns {string} The digits, lowercase.
   */
  static #hexOfMagnitude(magnitude) {
    const hex = magnitude.toString(16);

    if ((hex.length & 1) !== 0) {
      return `0${hex}`;
    }

    // `0`-`7` are below `8` (code 56).
    return (hex.charCodeAt(0) >= 56) ? `00${hex}` : hex;
  }

  /**
   * Converts 9 or more bytes to a `bigint` by a loop over 64-bit pieces,
   * each two `number`s, after the bytes before the rest divide into pieces
   * of 8. Based on `labs` `bigintFromMtcDirect()`, which also builds a large
   * negative value from its complement.
   *
   * @param {Uint8Array} bytes The bytes, at least 9.
   * @param {boolean} negative Whether the value is negative.
   * @returns {bigint} The integer.
   */
  static #toBigintByPieces(bytes, negative) {
    // Shifting a large negative `bigint` is slower than shifting a
    // non-negative one, so we build a negative value as the complement of
    // its complement: the loop runs over complemented bytes.
    const mask   = negative ? 0xff : 0x00;
    const length = bytes.length;
    const head   = length & 7;
    let   result = 0n;
    let   i      = 0;

    for (; i < head; i++) {
      result = (result << 8n) | BigInt(bytes[i] ^ mask);
    }

    for (; i < length; i += 8) {
      const high = ((bytes[i] << 24) | (bytes[i + 1] << 16)
        | (bytes[i + 2] << 8) | bytes[i + 3]) ^ (mask * 0x0101_0101);
      const low = ((bytes[i + 4] << 24) | (bytes[i + 5] << 16)
        | (bytes[i + 6] << 8) | bytes[i + 7]) ^ (mask * 0x0101_0101);

      result = (result << 64n)
        | (BigInt(high >>> 0) << 32n)
        | BigInt(low >>> 0);
    }

    return negative ? ~result : result;
  }

  /**
   * Converts 1 to 8 bytes to a `bigint`, through `number`s: up to 4 bytes
   * sign-extended from the top of a 32-bit integer, and the rest unsigned.
   * Copied from `labs` `base/bytes/src/bigint-uint8-direct.ts`,
   * `bigintFromMtcDirect()`, with its types removed.
   *
   * @param {Uint8Array} bytes The bytes, 1 to 8.
   * @returns {bigint} The integer.
   */
  static #toBigintSmall(bytes) {
    switch (bytes.length) {
      case 1: {
        // `(x << 24) >> 24` to sign extend. Similar below.
        return BigInt((bytes[0] << 24) >> 24);
      }

      case 2: {
        return BigInt(((bytes[0] << 24) | (bytes[1] << 16)) >> 16);
      }

      case 3: {
        return BigInt(
          ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8)) >> 8);
      }

      case 4: {
        return BigInt(
          (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]);
      }

      case 5: {
        const subResult1 = BigInt(
          (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]);
        const subResult2 = BigInt(bytes[4]);
        return (subResult1 << 8n) | subResult2;
      }

      case 6: {
        const subResult1 = BigInt(
          (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]);
        const subResult2 = BigInt((bytes[4] << 8) | bytes[5]);
        return (subResult1 << 16n) | subResult2;
      }

      case 7: {
        const subResult1 = BigInt(
          (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]);
        const subResult2 = BigInt(
          (bytes[4] << 16) | (bytes[5] << 8) | bytes[6]);
        return (subResult1 << 24n) | subResult2;
      }

      default: {
        const subResult1 = BigInt(
          (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]);
        const subResult2 = BigInt(
          (bytes[4] << 24) | (bytes[5] << 16) | (bytes[6] << 8) | bytes[7])
          & 0xffff_ffffn;
        return (subResult1 << 32n) | subResult2;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
