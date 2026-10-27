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
   * Converts a `bigint` to its minimal two's-complement big-endian bytes.
   *
   * @param {bigint} n The integer.
   * @returns {Uint8Array} The bytes, at least one.
   */
  static fromBigint(n) {
    if (typeof n !== 'bigint') {
      throw FabrivalArgumentError.mustBe('n', 'bigint');
    }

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

  static {
    Object.freeze(this);
  }
}
