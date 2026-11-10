import { FabrivalArgumentError } from '@this/error';

/**
 * Conversion between `bigint`s and their minimal two's-complement big-endian
 * byte form, the form in which the FVJ1 encoding and the `fid1` hash byte
 * stream both carry integers. Minimal means the fewest bytes that hold the
 * value with its sign: `0n` is `00`, `127n` is `7f`, `128n` is `00 80`,
 * `-1n` is `ff`, `-128n` is `80`, and `-129n` is `ff 7f`.
 */
export class TwosComplement {
  //
  // Static members
  //

  /**
   * @type {number} How many bytes `toBigint()` converts together, as one
   * string of hex digits, before joining the strings.
   */
  static #CHUNK = 4096;

  /**
   * @type {Uint16Array} The character codes of the two lowercase hex digits
   * of each byte value: those of byte `b` at `2 * b` and `2 * b + 1`.
   */
  static #HEX_CODES = Uint16Array.from(
    { length: 512 },
    (_unused, i) => (i >> 1).toString(16).padStart(2, '0').charCodeAt(i & 1));

  /**
   * @type {number} The most bytes that `toBigint()` converts by a loop over
   * whole `number`s rather than through hex digits: about where the hex
   * digits become the faster way.
   */
  static #LIMB_LOOP_MAX = 128;

  /**
   * @type {number} The most bytes whose value always fits exactly in a
   * `number`.
   */
  static #NUMBER_BYTES = 6;

  /**
   * @type {bigint} The largest magnitude converted through a `number`
   * rather than through hex digits: `2^48 - 1`, the largest that
   * {@link #NUMBER_BYTES} bytes hold.
   */
  static #NUMBER_MAX = (1n << 48n) - 1n;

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

    // A negative `n`'s bytes are the complement of those of `~n` (that is,
    // `-n - 1n`), which is non-negative. So both signs come down to the
    // minimal bytes of a non-negative magnitude, complemented for a negative
    // `n`, and taken from one `number` when small, or else from its hex
    // digits (a linear conversion).
    const negative  = n < 0n;
    const mask      = negative ? 0xff : 0x00;
    const magnitude = negative ? ~n : n;

    if (magnitude <= TwosComplement.#NUMBER_MAX) {
      return TwosComplement.#fromSmall(Number(magnitude), mask);
    }

    const hex      = magnitude.toString(16);
    const odd      = hex.length & 1;
    // The first byte's digits: one, if there is an odd number of them.
    const first    = odd
      ? TwosComplement.#digitValue(hex, 0)
      : ((TwosComplement.#digitValue(hex, 0) << 4)
        | TwosComplement.#digitValue(hex, 1));
    // A leading zero byte, when the top bit is set, keeps the sign clear.
    const lead     = (first & 0x80) ? 1 : 0;
    const digitEnd = hex.length;
    const result   = new Uint8Array(lead + ((digitEnd + odd) >> 1));

    result.fill(mask, 0, lead);
    result[lead] = first ^ mask;

    for (let at = lead + 1, d = 2 - odd; d < digitEnd; at++, d += 2) {
      result[at] = ((TwosComplement.#digitValue(hex, d) << 4)
        | TwosComplement.#digitValue(hex, d + 1)) ^ mask;
    }

    return result;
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

    // As in `fromBigint()`: a negative value's bytes are the complement of
    // those of `~value`, which is non-negative. Its magnitude comes from one
    // `number`, from a loop over `number`s, or (past a small size, so that
    // the time is linear) from hex digits.
    const negative = (bytes[0] & 0x80) !== 0;
    const mask     = negative ? 0xff : 0x00;
    let   magnitude;

    if (bytes.length <= TwosComplement.#NUMBER_BYTES) {
      magnitude = BigInt(
        TwosComplement.#numberFrom(bytes, 0, bytes.length, mask));
    } else if (bytes.length <= TwosComplement.#LIMB_LOOP_MAX) {
      // Short enough that a loop over whole `number`s, each shifting the
      // result, is faster than going through hex digits.
      const length = bytes.length;
      const size   = TwosComplement.#NUMBER_BYTES;
      const shift  = BigInt(size * 8);
      let   at     = (length % size) || size;

      magnitude = BigInt(TwosComplement.#numberFrom(bytes, 0, at, mask));

      for (; at < length; at += size) {
        magnitude = (magnitude << shift)
          | BigInt(TwosComplement.#numberFrom(bytes, at, at + size, mask));
      }
    } else {
      // Long: through hex digits, a linear conversion.
      const hexCodes = TwosComplement.#HEX_CODES;
      const chunk    = TwosComplement.#CHUNK;
      // A plain array, because `String.fromCharCode.apply()` is fastest with
      // one.
      const codes    = new Array(Math.min(chunk, bytes.length) * 2).fill(0);
      const parts    = [];

      for (let at = 0; at < bytes.length; at += chunk) {
        const end   = Math.min(at + chunk, bytes.length);
        let   count = 0;

        for (let i = at; i < end; i++) {
          const code = (bytes[i] ^ mask) * 2;

          codes[count++] = hexCodes[code];
          codes[count++] = hexCodes[code + 1];
        }

        if (count < codes.length) {
          // The last chunk, shorter than the others.
          codes.length = count;
        }

        parts.push(String.fromCharCode.apply(null, codes));
      }

      magnitude = BigInt(`0x${parts.join('')}`);
    }

    return negative ? ~magnitude : magnitude;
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
   * Gets the value of the hex digit at a position in a string of lowercase
   * hex digits.
   *
   * @param {string} hex The digits.
   * @param {number} at The position.
   * @returns {number} The digit's value.
   */
  static #digitValue(hex, at) {
    const c = hex.charCodeAt(at);

    // `0`-`9` are 48-57, and `a`-`f` are 97-102.
    return (c <= 57) ? (c - 48) : (c - 87);
  }

  /**
   * Makes the minimal bytes of a magnitude that fits exactly in a `number`,
   * complemented for a negative value.
   *
   * @param {number} magnitude The magnitude, a non-negative integer no more
   *   than {@link #NUMBER_MAX}.
   * @param {number} mask `0xff` to complement the bytes, or `0x00`.
   * @returns {Uint8Array} The bytes.
   */
  static #fromSmall(magnitude, mask) {
    // The fewest bytes whose top bit, the sign, is clear.
    let count = 1;
    let limit = 0x80;

    while (magnitude >= limit) {
      count++;
      limit *= 256;
    }

    const result = new Uint8Array(count);
    let   value  = magnitude;

    for (let i = count - 1; i >= 0; i--) {
      result[i] = (value % 256) ^ mask;
      value     = Math.floor(value / 256);
    }

    return result;
  }

  /**
   * Gets the value of a run of bytes, at most {@link #NUMBER_BYTES} of them,
   * as a `number`, each byte first combined with a mask.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} start The start of the run.
   * @param {number} end The end of the run, exclusive.
   * @param {number} mask `0xff` to complement the bytes, or `0x00`.
   * @returns {number} The value.
   */
  static #numberFrom(bytes, start, end, mask) {
    let value = 0;

    for (let i = start; i < end; i++) {
      value = (value * 256) + (bytes[i] ^ mask);
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
