import { FlanArgError } from '@this/error';

/**
 * Access to the bits of a binary64 `number`, its IEEE 754 encoding: the sign
 * bit, the 11 bits of the biased exponent, and the 52 bits of the fraction,
 * read and written either as two 32-bit words (the high word holding the
 * sign, the exponent, and the top 20 bits of the fraction) or as one 64-bit
 * `bigint`. Also makes exact powers of two, and reads the C language's
 * hexadecimal floating-point constants (`0x1.62e42fefa38p-1`), the form in
 * which the constants and tables of the power function are written.
 */
export class FloatBits {
  //
  // Static members
  //

  /**
   * @type {RegExp} A C hexadecimal floating-point constant: its sign, its
   * whole and fractional hex digits, and its binary exponent.
   */
  static #HEX_CONSTANT =
    /^(-?)0x([0-9a-f]+)(?:\.([0-9a-f]*))?p([-+]?[0-9]+)$/;

  /**
   * @type {DataView} Scratch space in which a `number` and its encoding are
   * converted, big-endian.
   */
  static #VIEW = new DataView(new ArrayBuffer(8));

  /**
   * Reads the whole of a `number`'s encoding.
   *
   * @param {number} x The number.
   * @returns {bigint} Its 64 bits, as an unsigned integer.
   */
  static bits(x) {
    const view = FloatBits.#VIEW;

    view.setFloat64(0, x);
    return view.getBigUint64(0);
  }

  /**
   * Makes a `number` from its encoding.
   *
   * @param {bigint} u The 64 bits, as an unsigned integer (taken modulo
   *   `2n ** 64n`).
   * @returns {number} The number they encode.
   */
  static fromBits(u) {
    const view = FloatBits.#VIEW;

    view.setBigUint64(0, BigInt.asUintN(64, u));
    return view.getFloat64(0);
  }

  /**
   * Reads a C hexadecimal floating-point constant, such as
   * `0x1.62e42fefa38p-1` or `-0x1.0001f0c80e8cep-3`, whose value must be a
   * `number` exactly, neither rounded nor out of range; or the C integer
   * constant `0`, as a table may write zero.
   *
   * @param {string} text The constant.
   * @returns {number} Its value.
   */
  static fromHex(text) {
    if (text === '0') {
      return 0;
    }

    const match = text.match(FloatBits.#HEX_CONSTANT);

    if (!match) {
      throw FlanArgError.mustBe('text', 'a hexadecimal floating-point constant');
    }

    const [, sign, whole, fraction = '', exponent] = match;
    const value = FloatBits.#exactValue(
      BigInt(`0x${whole}${fraction}`),
      Number(exponent) - (4 * fraction.length));

    return (sign === '-') ? -value : value;
  }

  /**
   * Reads a table of C hexadecimal floating-point constants (see
   * {@link #fromHex}), whose entries are each a constant or an array of them.
   *
   * @param {ReadonlyArray<string|ReadonlyArray<string>>} table The table.
   * @returns {ReadonlyArray<*>} The values, in the same shape, frozen.
   */
  static fromHexTable(table) {
    return Object.freeze(table.map((entry) => {
      return (typeof entry === 'string')
        ? FloatBits.fromHex(entry)
        : Object.freeze(entry.map((text) => FloatBits.fromHex(text)));
    }));
  }

  /**
   * Makes a `number` from the two words of its encoding.
   *
   * @param {number} high The high 32 bits, as an unsigned integer.
   * @param {number} low The low 32 bits, as an unsigned integer.
   * @returns {number} The number they encode.
   */
  static fromWords(high, low) {
    const view = FloatBits.#VIEW;

    view.setUint32(0, high);
    view.setUint32(4, low);
    return view.getFloat64(0);
  }

  /**
   * Reads the high word of a `number`'s encoding.
   *
   * @param {number} x The number.
   * @returns {number} Its high 32 bits, as an unsigned integer.
   */
  static high(x) {
    const view = FloatBits.#VIEW;

    view.setFloat64(0, x);
    return view.getUint32(0);
  }

  /**
   * Counts the leading zero bits of a 64-bit unsigned integer, as C's
   * `__builtin_clzll()` does, for a value which is not zero.
   *
   * @param {bigint} u The integer, greater than `0n` and less than `2n ** 64n`.
   * @returns {number} The count.
   */
  static leadingZeros64(u) {
    const high = Number(u >> 32n);

    return (high !== 0)
      ? Math.clz32(high)
      : 32 + Math.clz32(Number(u & 0xffff_ffffn));
  }

  /**
   * Reads the low word of a `number`'s encoding.
   *
   * @param {number} x The number.
   * @returns {number} Its low 32 bits, as an unsigned integer.
   */
  static low(x) {
    const view = FloatBits.#VIEW;

    view.setFloat64(0, x);
    return view.getUint32(4);
  }

  /**
   * Makes a power of two which is a `number`, from its exponent.
   *
   * @param {number} k The exponent, an integer from `-1074` to `1023`.
   * @returns {number} `2` to the power `k`, exactly.
   */
  static pow2(k) {
    if (k >= -1022) {
      return FloatBits.fromWords((k + 1023) * 0x10_0000, 0);
    }

    // A subnormal: one bit of the fraction.
    const bit = k + 1074;

    return (bit >= 32)
      ? FloatBits.fromWords(1 << (bit - 32), 0)
      : FloatBits.fromWords(0, (1 << bit) >>> 0);
  }

  /**
   * Counts the trailing zero bits of a 64-bit unsigned integer, as C's
   * `__builtin_ctzll()` does, for a value which is not zero.
   *
   * @param {bigint} u The integer, greater than `0n` and less than `2n ** 64n`.
   * @returns {number} The count.
   */
  static trailingZeros64(u) {
    const low = Number(u & 0xffff_ffffn);

    return (low !== 0)
      ? FloatBits.#trailingZeros32(low)
      : 32 + FloatBits.#trailingZeros32(Number(u >> 32n));
  }

  /**
   * Gives `m * 2 ** e` as a `number`, for a value which is one exactly.
   *
   * @param {bigint} m The significand, non-negative.
   * @param {number} e The exponent.
   * @returns {number} The value.
   */
  static #exactValue(m, e) {
    if (m === 0n) {
      return 0;
    }

    // Moves the factors of two from the significand to the exponent, so that
    // the significand of an exact value fits in 53 bits.
    while ((m & 1n) === 0n) {
      m >>= 1n;
      e++;
    }

    const value = ((m < (1n << 53n)) && (e >= -1074) && (e <= 1023))
      ? Number(m) * FloatBits.pow2(e)
      : NaN;

    if (!Number.isFinite(value)) {
      throw FlanArgError.mustBe('text', 'an exact `number`');
    }

    return value;
  }

  /**
   * Counts the trailing zero bits of a 32-bit unsigned integer which is not
   * zero.
   *
   * @param {number} u The integer.
   * @returns {number} The count.
   */
  static #trailingZeros32(u) {
    return 31 - Math.clz32(u & -u);
  }

  static {
    Object.freeze(this);
  }
}
