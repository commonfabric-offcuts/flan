import { FloatBits } from '#p/FloatBits';

/**
 * A number with a 128-bit significand, CORE-MATH's `dint64_t`, with which
 * `FloatPow` computes the second phase of a power: the value
 * `(-1) ** sgn * (hi + lo / 2 ** 64) * 2 ** (ex - 63)`, with the significand
 * normalized (`hi`'s top bit set) except in zero, whose `hi` is `0n`. Its
 * operations truncate as CORE-MATH's do, bit for bit, since the bounds of the
 * proof of the power function are bounds on these operations' errors.
 *
 * Based on CORE-MATH's `src/binary64/pow/dint.h` (and `dint_toi()`,
 * `dint_tod()`, and `dint_tod_subnormal()` of `pow.h`, for rounding to
 * nearest only), by Tom Hubrecht and Paul Zimmermann, MIT license (see
 * `FloatPow`): each method names the function it ports, and keeps its
 * structure. The 64-bit and 128-bit unsigned integers of C are `bigint`s here,
 * reduced modulo `2n ** 64n` or `2n ** 128n` wherever C's arithmetic wraps.
 */
export class Dint {
  /** @type {bigint} The high 64 bits of the significand. */
  #hi;

  /** @type {bigint} The low 64 bits of the significand. */
  #lo;

  /** @type {number} The exponent. */
  #ex;

  /** @type {number} The sign: `0` for positive, `1` for negative. */
  #sgn;

  /**
   * Constructs an instance.
   *
   * @param {bigint} hi The high 64 bits of the significand.
   * @param {bigint} lo The low 64 bits of the significand.
   * @param {number} ex The exponent.
   * @param {number} sgn The sign: `0` for positive, `1` for negative.
   */
  constructor(hi, lo, ex, sgn) {
    this.#hi  = hi;
    this.#lo  = lo;
    this.#ex  = ex;
    this.#sgn = sgn;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The exponent. */
  get ex() {
    return this.#ex;
  }

  /** @returns {bigint} The high 64 bits of the significand. */
  get hi() {
    return this.#hi;
  }

  /** @returns {bigint} The low 64 bits of the significand. */
  get lo() {
    return this.#lo;
  }

  /** @returns {bigint} The whole significand, 128 bits (C's `r`). */
  get r() {
    return (this.#hi << 64n) | this.#lo;
  }

  /** @returns {number} The sign: `0` for positive, `1` for negative. */
  get sgn() {
    return this.#sgn;
  }

  /**
   * The sum of this value and another, with error at most 2 units in the
   * last place of the 128 bits (one where the signs are the same), and
   * exact where Sterbenz's lemma applies: `add_dint()`.
   *
   * @param {Dint} other The other value.
   * @returns {Dint} The sum.
   */
  add(other) {
    let a = /** @type {Dint} */ (this);
    let b = other;

    if ((a.#hi | a.#lo) === 0n) {
      return b;
    }

    switch (Dint.#compareAbs(a, b)) {
      case 0: {
        if (a.#sgn !== b.#sgn) {
          return Dint.ZERO;
        }

        return new Dint(a.#hi, a.#lo, a.#ex + 1, a.#sgn);
      }

      case -1: {
        [a, b] = [b, a];
        break;
      }
    }

    // From here on, `|a| > |b|`, so `a.#ex >= b.#ex`.

    const bigA = a.r;
    const k    = a.#ex - b.#ex;
    let   bigB = b.r;

    if (k !== 0) {
      // C's `k` is unsigned: a difference which is not from 1 to 127 shifts
      // everything out.
      bigB = ((k > 0) && (k < 128)) ? (bigB >> BigInt(k)) : 0n;
    }

    let c;
    let ex = a.#ex;

    if (a.#sgn !== b.#sgn) {
      // The signs differ: `c = A + (-B)`. The case of Sterbenz's lemma,
      // `|a| / 2 <= |b| <= |a|`, can occur only where `k` is 0, in which case
      // `B` is not truncated, and `c` is exact; or where `k` is 1 and the
      // shift below is not 0, in which case `c` is made exact.
      c = (bigA - bigB) & Dint.#M128;

      // `c` is not 0, since `|a| = |b|` is excluded.
      let shift = Dint.#leadingZeros128(c);

      if (shift > 0) {
        c = (k === 1)
          ? ((bigA << BigInt(shift)) - (b.r << BigInt(shift - 1))) & Dint.#M128
          : ((bigA << BigInt(shift)) - (bigB << BigInt(shift))) & Dint.#M128;
        ex -= shift;
        shift = FloatBits.leadingZeros64(c >> 64n);
      }

      c = (c << BigInt(shift)) & Dint.#M128;
      ex -= shift;
    } else {
      c = (bigA + bigB) & Dint.#M128;

      if (c < bigA) {
        c = (1n << 127n) | (c >> 1n);
        ex++;
      }
    }

    return Dint.#fromR(c, ex, a.#sgn);
  }

  /**
   * The sum of this value and another, as {@link #add} gives it but for
   * considering only the high 64 bits of each, with error at most 2 units in
   * the last place of those 64 bits: `add_dint_11()`. As in CORE-MATH, which
   * writes this sum's 64 bits over the high half of the other value, which
   * is the output in every call there, the low 64 bits of the result are the
   * other value's, unless the result is one of the values.
   *
   * @param {Dint} other The other value.
   * @returns {Dint} The sum.
   */
  add11(other) {
    let a = /** @type {Dint} */ (this);
    let b = other;

    if (a.#hi === 0n) {
      return b;
    } else if (b.#hi === 0n) {
      return a;
    }

    switch (Dint.#compareAbs11(a, b)) {
      case 0: {
        if (a.#sgn !== b.#sgn) {
          return Dint.ZERO;
        }

        return new Dint(a.#hi, a.#lo, a.#ex + 1, a.#sgn);
      }

      case -1: {
        [a, b] = [b, a];
        break;
      }
    }

    // From here on, `|a| > |b|`, so `a.#ex >= b.#ex`.

    const bigA = a.#hi;
    let   bigB = b.#hi;

    if (a.#ex > b.#ex) {
      const k = a.#ex - b.#ex;

      bigB = (k < 64) ? (bigB >> BigInt(k)) : 0n;
    }

    let c;
    let ex = a.#ex;

    if (a.#sgn !== b.#sgn) {
      // The signs differ: `c = A + (-B)`, in 64 bits.
      c = (bigA - bigB) & Dint.#M64;

      // `c` is not 0, since `|a| = |b|` is excluded.
      let shift = FloatBits.leadingZeros64(c);

      if (shift > 0) {
        const s = BigInt(shift);

        c = (((bigA << s) & Dint.#M64) - ((bigB << s) & Dint.#M64))
          & Dint.#M64;
        ex -= shift;
        shift = FloatBits.leadingZeros64(c);
      }

      c = (c << BigInt(shift)) & Dint.#M64;
      ex -= shift;
    } else {
      c = (bigA + bigB) & Dint.#M64;

      if (c < bigA) {
        c = (1n << 63n) | (c >> 1n);
        ex++;
      }
    }

    return new Dint(c, other.#lo, ex, a.#sgn);
  }

  /**
   * Compares the magnitudes of this value and another: `cmp_dint_abs()`.
   *
   * @param {Dint} other The other value.
   * @returns {number} `-1`, `0`, or `1`, as `|this|` is less than, equal to,
   *   or greater than `|other|`.
   */
  compareAbs(other) {
    return Dint.#compareAbs(this, other);
  }

  /**
   * The product of this value and another, with error at most 6 units in the
   * last place of the 128 bits: `mul_dint()`.
   *
   * @param {Dint} other The other value.
   * @returns {Dint} The product.
   */
  mul(other) {
    const a  = this;
    const bh = other.#hi;
    const bl = other.#lo;

    // The two middle terms.
    const m1 = a.#hi * bl;
    const m2 = a.#lo * bh;

    // The 128-bit product of the high terms, and the middle terms' high
    // halves, which cannot overflow 128 bits.
    let r = (a.#hi * bh) + (m1 >> 64n) + (m2 >> 64n);

    // Normalizes, so that the high half starts with a 1.
    const ex = Number(r >> 127n);

    r = (r << BigInt(1 - ex)) & Dint.#M128;

    return Dint.#fromR(r, a.#ex + other.#ex + ex, a.#sgn ^ other.#sgn);
  }

  /**
   * The product of this value and another whose low 64 bits are taken to be
   * `0`, exactly: `mul_dint_11()`, for this value's low 64 bits also `0`.
   *
   * @param {Dint} other The other value.
   * @returns {Dint} The product.
   */
  mul11(other) {
    let r = this.#hi * other.#hi;

    const ex = Number(r >> 127n);

    r = (r << BigInt(1 - ex)) & Dint.#M128;

    return Dint.#fromR(r, this.#ex + other.#ex + ex, this.#sgn ^ other.#sgn);
  }

  /**
   * The product of this value and another whose low 64 bits are taken to be
   * `0`, with error at most 2 units in the last place of the 128 bits:
   * `mul_dint_21()`.
   *
   * @param {Dint} other The other value.
   * @returns {Dint} The product.
   */
  mul21(other) {
    const bh = other.#hi;
    let   r  = (this.#hi * bh) + ((this.#lo * bh) >> 64n);

    const ex = Number(r >> 127n);

    r = (r << BigInt(1 - ex)) & Dint.#M128;

    return Dint.#fromR(r, this.#ex + other.#ex + ex, this.#sgn ^ other.#sgn);
  }

  /**
   * The product of this value and an integer, with error less than 1 unit in
   * the last place of the 128 bits: `mul_dint_int64()`.
   *
   * @param {number} b The integer, of magnitude less than `2 ** 53`.
   * @returns {Dint} The product.
   */
  mulInt(b) {
    if (b === 0) {
      return Dint.ZERO;
    }

    const c   = BigInt(Math.abs(b));
    const sgn = (b < 0) ? (1 - this.#sgn) : this.#sgn;
    let   ex  = this.#ex + 64;
    let   r   = this.#hi * c;

    // If `c` is 1, the high half can be 0.
    const rh = r >> 64n;
    const m  = (rh !== 0n) ? FloatBits.leadingZeros64(rh) : 64;

    r = (r << BigInt(m)) & Dint.#M128;
    ex -= m;

    // `m` is at least 1, since `c` is less than `2 ** 63`; and
    // `l << (m - 1)` does not overflow 128 bits.
    const l = (((this.#lo * c) << BigInt(m - 1)) & Dint.#M128) >> 63n;

    r = (r + l) & Dint.#M128;

    if (r < l) {
      r = (1n << 127n) | (r >> 1n);
      ex++;
    }

    return Dint.#fromR(r, ex, sgn);
  }

  /**
   * This value as an integer, rounded toward zero: `dint_toi()`.
   *
   * @returns {number} The integer, of magnitude less than `2 ** 53`.
   */
  toInteger() {
    if (this.#ex < 0) {
      return 0;
    }

    const r = Number(this.#hi >> BigInt(63 - this.#ex));

    return (this.#sgn !== 0) ? -r : r;
  }

  /**
   * This value rounded to the nearest `number`, ties to even: `dint_tod()`,
   * rounding to nearest. A value past the greatest finite `number` gives an
   * infinity, and one in the subnormal range is rounded there.
   *
   * @returns {number} The rounded value.
   */
  toNumber() {
    if (this.#ex < -1022) {
      return this.#toSubnormal();
    }

    const hi = this.#hi;

    // `r` is the significand, in `[1, 2)`, and `rd` the part of a unit in
    // the last place which the rest of the significand rounds it by: a half
    // unit for the round bit, and a quarter more for the sticky bits.
    let r  = FloatBits.fromBits((hi >> 11n) | (0x3ffn << 52n));
    let rd = 0.0;

    if (((hi >> 10n) & 1n) !== 0n) {
      rd += Dint.#HALF_ULP;
    }

    if (((hi & 0x3ffn) !== 0n) || (this.#lo !== 0n)) {
      rd += Dint.#QUARTER_ULP;
    }

    if (this.#sgn !== 0) {
      r  = -r;
      rd = -rd;
    }

    r += rd;

    let e;

    if (this.#ex > 1023) {
      if (this.#ex === 1024) {
        // `2 ** 1024 <= |a| < 2 ** 1025`.
        r *= 2.0;
        e = FloatBits.pow2(1023);
      } else {
        // `|a| >= 2 ** 1025`.
        r = Number.MAX_VALUE;
        e = Number.MAX_VALUE;
      }
    } else {
      e = FloatBits.pow2(this.#ex);
    }

    return r * e;
  }

  /**
   * This value rounded to the nearest `number`, for a value in the subnormal
   * range: `dint_tod_subnormal()`, rounding to nearest.
   *
   * @returns {number} The rounded value.
   */
  #toSubnormal() {
    // How far to shift the significand right, so that the last bit of `hi`
    // is `2 ** -1074`; at least 12.
    const ex = -(1011 + this.#ex);
    const hi = this.#hi;

    if (ex >= 64) {
      // Every bit is shifted out: `|a| < 2 ** -1074`.
      const rb     = hi >> 63n;
      const sb     = ((hi << 1n) & Dint.#M64) | this.#lo;
      const result = ((ex > 64) || (rb === 0n) || (sb === 0n))
        ? 0.0
        : FloatBits.pow2(-1074);

      return (this.#sgn !== 0) ? -result : result;
    }

    const rb = (hi >> BigInt(ex - 1)) & 1n;
    const sb = (((hi << BigInt(65 - ex)) & Dint.#M64) !== 0n)
      || (this.#lo !== 0n);
    let   m  = hi >> BigInt(ex);

    m += sb ? rb : (m & rb);

    // `m` is at most `2 ** 52`, and is the bits of the result but for its
    // sign (`2 ** 52` being the least normal `number`).
    return FloatBits.fromBits(m | (BigInt(this.#sgn) << 63n));
  }

  //
  // Static members
  //

  /** @type {number} Half a unit in the last place of `1.0`, `2 ** -53`. */
  static #HALF_ULP = FloatBits.pow2(-53);

  /** @type {bigint} The mask of 64 bits. */
  static #M64 = (1n << 64n) - 1n;

  /** @type {bigint} The mask of 128 bits. */
  static #M128 = (1n << 128n) - 1n;

  /** @type {number} A quarter of a unit in the last place of `1.0`. */
  static #QUARTER_ULP = FloatBits.pow2(-54);

  /** @type {Dint} Minus one: `M_ONE`. */
  static M_ONE = new Dint(0x8000_0000_0000_0000n, 0n, 0, 1);

  /**
   * @type {Dint} The nearest approximation of `log(2)`, with absolute error
   * less than `2 ** -129.97`: `LOG2`.
   */
  static LOG2 =
    new Dint(0xb172_17f7_d1cf_79abn, 0xc9e3_b398_03f2_f6afn, -1, 0);

  /**
   * @type {Dint} An approximation of `2 ** 12 / log(2)`, with absolute error
   * less than `2 ** -52.96`: `LOG2_INV`.
   */
  static LOG2_INV = new Dint(0xb8aa_3b29_5c17_f0bcn, 0n, 12, 0);

  /**
   * @type {Dint} Zero, whose rounding to a `number` is `0.0`: `ZERO`.
   */
  static ZERO = new Dint(0n, 0n, -1076, 0);

  /**
   * @type {ReadonlyArray<Dint>} The approximations of the inverse of `x` for
   * `i / 2 ** 7 <= x < (i + 1) / 2 ** 7`, for `90 <= i <= 181`, at index
   * `i - 90`: of 9 bits each, and exactly `1` for `i` 127 and 128
   * (`_INVERSE_2_1`). There is no rounding error here; the only approximation
   * error is in {@link #LOG_INV_2_1}.
   */
  static INVERSE_2_1 = Object.freeze([
    new Dint(0xb500000000000000n, 0x0n, 0, 0), // i=90
    new Dint(0xb300000000000000n, 0x0n, 0, 0), // i=91
    new Dint(0xb100000000000000n, 0x0n, 0, 0), // i=92
    new Dint(0xaf00000000000000n, 0x0n, 0, 0), // i=93
    new Dint(0xad80000000000000n, 0x0n, 0, 0), // i=94
    new Dint(0xab80000000000000n, 0x0n, 0, 0), // i=95
    new Dint(0xaa00000000000000n, 0x0n, 0, 0), // i=96
    new Dint(0xa800000000000000n, 0x0n, 0, 0), // i=97
    new Dint(0xa680000000000000n, 0x0n, 0, 0), // i=98
    new Dint(0xa480000000000000n, 0x0n, 0, 0), // i=99
    new Dint(0xa300000000000000n, 0x0n, 0, 0), // i=100
    new Dint(0xa180000000000000n, 0x0n, 0, 0), // i=101
    new Dint(0xa000000000000000n, 0x0n, 0, 0), // i=102
    new Dint(0x9e80000000000000n, 0x0n, 0, 0), // i=103
    new Dint(0x9d00000000000000n, 0x0n, 0, 0), // i=104
    new Dint(0x9b80000000000000n, 0x0n, 0, 0), // i=105
    new Dint(0x9a00000000000000n, 0x0n, 0, 0), // i=106
    new Dint(0x9880000000000000n, 0x0n, 0, 0), // i=107
    new Dint(0x9700000000000000n, 0x0n, 0, 0), // i=108
    new Dint(0x9580000000000000n, 0x0n, 0, 0), // i=109
    new Dint(0x9480000000000000n, 0x0n, 0, 0), // i=110
    new Dint(0x9300000000000000n, 0x0n, 0, 0), // i=111
    new Dint(0x9180000000000000n, 0x0n, 0, 0), // i=112
    new Dint(0x9080000000000000n, 0x0n, 0, 0), // i=113
    new Dint(0x8f00000000000000n, 0x0n, 0, 0), // i=114
    new Dint(0x8e00000000000000n, 0x0n, 0, 0), // i=115
    new Dint(0x8c80000000000000n, 0x0n, 0, 0), // i=116
    new Dint(0x8b80000000000000n, 0x0n, 0, 0), // i=117
    new Dint(0x8a80000000000000n, 0x0n, 0, 0), // i=118
    new Dint(0x8900000000000000n, 0x0n, 0, 0), // i=119
    new Dint(0x8800000000000000n, 0x0n, 0, 0), // i=120
    new Dint(0x8700000000000000n, 0x0n, 0, 0), // i=121
    new Dint(0x8580000000000000n, 0x0n, 0, 0), // i=122
    new Dint(0x8480000000000000n, 0x0n, 0, 0), // i=123
    new Dint(0x8380000000000000n, 0x0n, 0, 0), // i=124
    new Dint(0x8280000000000000n, 0x0n, 0, 0), // i=125
    new Dint(0x8180000000000000n, 0x0n, 0, 0), // i=126
    new Dint(0x8000000000000000n, 0x0n, 0, 0), // i=127
    new Dint(0x8000000000000000n, 0x0n, 0, 0), // i=128
    new Dint(0xfd00000000000000n, 0x0n, -1, 0), // i=129
    new Dint(0xfb00000000000000n, 0x0n, -1, 0), // i=130
    new Dint(0xf900000000000000n, 0x0n, -1, 0), // i=131
    new Dint(0xf780000000000000n, 0x0n, -1, 0), // i=132
    new Dint(0xf580000000000000n, 0x0n, -1, 0), // i=133
    new Dint(0xf380000000000000n, 0x0n, -1, 0), // i=134
    new Dint(0xf200000000000000n, 0x0n, -1, 0), // i=135
    new Dint(0xf000000000000000n, 0x0n, -1, 0), // i=136
    new Dint(0xee80000000000000n, 0x0n, -1, 0), // i=137
    new Dint(0xec80000000000000n, 0x0n, -1, 0), // i=138
    new Dint(0xeb00000000000000n, 0x0n, -1, 0), // i=139
    new Dint(0xe900000000000000n, 0x0n, -1, 0), // i=140
    new Dint(0xe780000000000000n, 0x0n, -1, 0), // i=141
    new Dint(0xe600000000000000n, 0x0n, -1, 0), // i=142
    new Dint(0xe480000000000000n, 0x0n, -1, 0), // i=143
    new Dint(0xe300000000000000n, 0x0n, -1, 0), // i=144
    new Dint(0xe100000000000000n, 0x0n, -1, 0), // i=145
    new Dint(0xdf80000000000000n, 0x0n, -1, 0), // i=146
    new Dint(0xde00000000000000n, 0x0n, -1, 0), // i=147
    new Dint(0xdc80000000000000n, 0x0n, -1, 0), // i=148
    new Dint(0xdb00000000000000n, 0x0n, -1, 0), // i=149
    new Dint(0xd980000000000000n, 0x0n, -1, 0), // i=150
    new Dint(0xd880000000000000n, 0x0n, -1, 0), // i=151
    new Dint(0xd700000000000000n, 0x0n, -1, 0), // i=152
    new Dint(0xd580000000000000n, 0x0n, -1, 0), // i=153
    new Dint(0xd400000000000000n, 0x0n, -1, 0), // i=154
    new Dint(0xd280000000000000n, 0x0n, -1, 0), // i=155
    new Dint(0xd180000000000000n, 0x0n, -1, 0), // i=156
    new Dint(0xd000000000000000n, 0x0n, -1, 0), // i=157
    new Dint(0xce80000000000000n, 0x0n, -1, 0), // i=158
    new Dint(0xcd80000000000000n, 0x0n, -1, 0), // i=159
    new Dint(0xcc00000000000000n, 0x0n, -1, 0), // i=160
    new Dint(0xcb00000000000000n, 0x0n, -1, 0), // i=161
    new Dint(0xc980000000000000n, 0x0n, -1, 0), // i=162
    new Dint(0xc880000000000000n, 0x0n, -1, 0), // i=163
    new Dint(0xc700000000000000n, 0x0n, -1, 0), // i=164
    new Dint(0xc600000000000000n, 0x0n, -1, 0), // i=165
    new Dint(0xc500000000000000n, 0x0n, -1, 0), // i=166
    new Dint(0xc380000000000000n, 0x0n, -1, 0), // i=167
    new Dint(0xc280000000000000n, 0x0n, -1, 0), // i=168
    new Dint(0xc180000000000000n, 0x0n, -1, 0), // i=169
    new Dint(0xc000000000000000n, 0x0n, -1, 0), // i=170
    new Dint(0xbf00000000000000n, 0x0n, -1, 0), // i=171
    new Dint(0xbe00000000000000n, 0x0n, -1, 0), // i=172
    new Dint(0xbd00000000000000n, 0x0n, -1, 0), // i=173
    new Dint(0xbc00000000000000n, 0x0n, -1, 0), // i=174
    new Dint(0xba80000000000000n, 0x0n, -1, 0), // i=175
    new Dint(0xb980000000000000n, 0x0n, -1, 0), // i=176
    new Dint(0xb880000000000000n, 0x0n, -1, 0), // i=177
    new Dint(0xb780000000000000n, 0x0n, -1, 0), // i=178
    new Dint(0xb680000000000000n, 0x0n, -1, 0), // i=179
    new Dint(0xb580000000000000n, 0x0n, -1, 0), // i=180
    new Dint(0xb480000000000000n, 0x0n, -1, 0) // i=181
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The approximations of
   * `-log(INVERSE_2_1[i - 90])`, for `90 <= i <= 181`, at index `i - 90`, with
   * error at most `2 ** -130` (absolute) and `2 ** -128` (relative)
   * (`_LOG_INV_2_1`).
   */
  static LOG_INV_2_1 = Object.freeze([
    new Dint(0xb1641795ce3ca97bn, 0x7af915300e517391n, -2, 1), // i=90
    new Dint(0xabb3b8ba2ad362a4n, 0xd5b6506cc17a01f1n, -2, 1), // i=91
    new Dint(0xa5f2fcabbbc506dan, 0x64ca4fb7ec323d73n, -2, 1), // i=92
    new Dint(0xa0218434353f1de8n, 0x6093efa632530ac8n, -2, 1), // i=93
    new Dint(0x9bb93315fec2d792n, 0xa7589fba0865790en, -2, 1), // i=94
    new Dint(0x95c981d5c4e924edn, 0x29404f5aa577d6b2n, -2, 1), // i=95
    new Dint(0x914a0fde7bcb2d12n, 0x1429ed3aea197a5dn, -2, 1), // i=96
    new Dint(0x8b3ae55d5d30701cn, 0xe63eab883717047en, -2, 1), // i=97
    new Dint(0x86a35abcd5ba5903n, 0xec81c3cbd925cccfn, -2, 1), // i=98
    new Dint(0x8073622d6a80e634n, 0x6a97009015316071n, -2, 1), // i=99
    new Dint(0xf7856e5ee2c9b290n, 0xc6f2a1b84190a7d7n, -3, 1), // i=100
    new Dint(0xee0de5055f63eb06n, 0x98a33316df83ba57n, -3, 1), // i=101
    new Dint(0xe47fbe3cd4d10d61n, 0x2ec0f797fdcd1257n, -3, 1), // i=102
    new Dint(0xdada8cf47dad2374n, 0x4ffb833c3409ee78n, -3, 1), // i=103
    new Dint(0xd11de0ff15ab18c9n, 0xb88d83d4cc613f20n, -3, 1), // i=104
    new Dint(0xc74946f4436a0552n, 0xc4f5cb531201c0d1n, -3, 1), // i=105
    new Dint(0xbd5c481086c848dfn, 0x1b596b5030403240n, -3, 1), // i=106
    new Dint(0xb3566a13956a86f6n, 0xff1b1e1574d9fd54n, -3, 1), // i=107
    new Dint(0xa9372f1d0da1bd17n, 0x200eb71e58cd36den, -3, 1), // i=108
    new Dint(0x9efe158766314e54n, 0xc571827efe892fc4n, -3, 1), // i=109
    new Dint(0x981eb8c723fe97f4n, 0xa31c134fb702d432n, -3, 1), // i=110
    new Dint(0x8db956a97b3d0148n, 0x3023472cd739f9den, -3, 1), // i=111
    new Dint(0x8338a89652cb7150n, 0xc647eb86498c2ce1n, -3, 1), // i=112
    new Dint(0xf85186008b15330bn, 0xe64b8b775997898dn, -4, 1), // i=113
    new Dint(0xe2f2a47ade3a18aen, 0xb0bf7c0b0d8bb4edn, -4, 1), // i=114
    new Dint(0xd49369d256ab1b28n, 0x5e9154e1d5263cd5n, -4, 1), // i=115
    new Dint(0xbed3b36bd8966422n, 0x240644d7d9ed08afn, -4, 1), // i=116
    new Dint(0xb032c549ba861d8en, 0xf74e27bc92ce336an, -4, 1), // i=117
    new Dint(0xa176e5f5323781ddn, 0xd4f935996c92e8ccn, -4, 1), // i=118
    new Dint(0x8b29b7751bd70743n, 0x12e0b9ee992f236dn, -4, 1), // i=119
    new Dint(0xf85186008b15330bn, 0xe64b8b775997898dn, -5, 1), // i=120
    new Dint(0xda16eb88cb8df614n, 0x68a63ecfb66e94acn, -5, 1), // i=121
    new Dint(0xac52dd7e4726a463n, 0x547a963a91bb3012n, -5, 1), // i=122
    new Dint(0x8d86cc491ecbfe16n, 0x51776453b7e8254dn, -5, 1), // i=123
    new Dint(0xdcfe013d7c8cbfden, 0xa32dbac46f30cfffn, -6, 1), // i=124
    new Dint(0x9e75221a352ba779n, 0xa52b7ea62f2198d0n, -6, 1), // i=125
    new Dint(0xbee23afc0853b6e9n, 0x289782c20df350a1n, -7, 1), // i=126
    new Dint(0x0n, 0x0n, 127, 1), // i=127
    new Dint(0x0n, 0x0n, 127, 1), // i=128
    new Dint(0xc122451c45155104n, 0xb16137f09a002b3cn, -7, 0), // i=129
    new Dint(0xa195492cc06604e6n, 0x4a18dff7cdb4ae5cn, -6, 0), // i=130
    new Dint(0xe31e9760a5578c63n, 0xf9eb2f284f31c35cn, -6, 0), // i=131
    new Dint(0x8a4f1f2002d46756n, 0x5be970314148c645n, -5, 0), // i=132
    new Dint(0xab8ae2601e777722n, 0x3b89d7f254f8d4dn, -5, 0), // i=133
    new Dint(0xcd0c3dab9ef3dd1bn, 0x13b26f298aa357c8n, -5, 0), // i=134
    new Dint(0xe65b9e6eed965c36n, 0xe09f5fe2058d6006n, -5, 0), // i=135
    new Dint(0x842cc5acf1d03445n, 0x1fecdfa819b96098n, -4, 0), // i=136
    new Dint(0x9103dae3c2a4ec67n, 0xe0863df62ab5671an, -4, 0), // i=137
    new Dint(0xa242f01edefd6a37n, 0x469355b78dc796e3n, -4, 0), // i=138
    new Dint(0xaf4ad26cbc8e5be7n, 0xe8b8b88a14ff0cen, -4, 0), // i=139
    new Dint(0xc0cbf17a071f80dcn, 0xf96ffdf76a147cccn, -4, 0), // i=140
    new Dint(0xce06196a692a41fbn, 0xbe3ccc15326765fn, -4, 0), // i=141
    new Dint(0xdb56446d6ad8deffn, 0xa8112e35a60e6375n, -4, 0), // i=142
    new Dint(0xe8bcbc410c9b219dn, 0xaf7df76ad29e5b60n, -4, 0), // i=143
    new Dint(0xf639cc185088fe5dn, 0x4066e87f2c0f7340n, -4, 0), // i=144
    new Dint(0x842cc5acf1d03445n, 0x1fecdfa819b96098n, -3, 0), // i=145
    new Dint(0x8b064012593d85a5n, 0x52013c7a80ad089bn, -3, 0), // i=146
    new Dint(0x91eb89524e100d23n, 0x8fd3df5c52d67e7bn, -3, 0), // i=147
    new Dint(0x98dcca69d27c263bn, 0x8e94203f336fc8c5n, -3, 0), // i=148
    new Dint(0x9fda2d2cc9465c4fn, 0x32b9565f5355182n, -3, 0), // i=149
    new Dint(0xa6e3dc4bde0e3cdbn, 0x570ff874170d2a9n, -3, 0), // i=150
    new Dint(0xab9be6480c66ea9en, 0x9ae21fd871b8d27cn, -3, 0), // i=151
    new Dint(0xb2ba75f46099cf8bn, 0x2c3c2e77904afa78n, -3, 0), // i=152
    new Dint(0xb9e5c83a7e8a655bn, 0xcbffe9661fe72421n, -3, 0), // i=153
    new Dint(0xc11e0b2a8d1e0ddbn, 0x9a631e830fd30904n, -3, 0), // i=154
    new Dint(0xc8636dcfe5e6ca0an, 0x88e72835b3292d50n, -3, 0), // i=155
    new Dint(0xcd43bc6f5d51c3e8n, 0xfbfb0e3f0fd23074n, -3, 0), // i=156
    new Dint(0xd49f69e456cf1b79n, 0x5f53bd2e406e66e7n, -3, 0), // i=157
    new Dint(0xdc08b985c11e9068n, 0x3b9cd767c3b1ac53n, -3, 0), // i=158
    new Dint(0xe1014558bfcda3e2n, 0x35470a74be1230ecn, -3, 0), // i=159
    new Dint(0xe881bf932af3dac0n, 0xc524848e3443e040n, -3, 0), // i=160
    new Dint(0xed89ed86a44a01aan, 0x11d49f96cb88317bn, -3, 0), // i=161
    new Dint(0xf52224f82557a459n, 0x8dcca8d7f17fa2a9n, -3, 0), // i=162
    new Dint(0xfa3a589a6f9146d8n, 0x388212895529a6fbn, -3, 0), // i=163
    new Dint(0x80f572b1363487b9n, 0xf5bd0b5b3479d5f4n, -2, 0), // i=164
    new Dint(0x8389c3026ac3139bn, 0x62dda9d2270fa1f4n, -2, 0), // i=165
    new Dint(0x86216b3b0b17188bn, 0x163ceae88f720f1en, -2, 0), // i=166
    new Dint(0x8a0b3f79b3bc180fn, 0x49b55ea7d3730d7n, -2, 0), // i=167
    new Dint(0x8cab69dcde17d2f7n, 0x3ad1aa142b94f16an, -2, 0), // i=168
    new Dint(0x8f4f0b3c44cfa2a2n, 0x586e9343c9cfdbacn, -2, 0), // i=169
    new Dint(0x934b1089a6dc93c1n, 0xdf5bb3b60554e152n, -2, 0), // i=170
    new Dint(0x95f783e6e49a9cfan, 0x4a5004f3ef063313n, -2, 0), // i=171
    new Dint(0x98a78f0e9ae71d85n, 0x2cdec34784707839n, -2, 0), // i=172
    new Dint(0x9b5b3bb5f088b766n, 0xd878bbe3d392be25n, -2, 0), // i=173
    new Dint(0x9e1293b9998c1daan, 0x5b035eae273a855fn, -2, 0), // i=174
    new Dint(0xa22c8f029cfa45a9n, 0xdb5b709e0b69e773n, -2, 0), // i=175
    new Dint(0xa4ed3f9de620f666n, 0x9b5e973353638c11n, -2, 0), // i=176
    new Dint(0xa7b1bf5dd4c07d4en, 0x699db68db75e9a7fn, -2, 0), // i=177
    new Dint(0xaa7a18dbdf0d44aan, 0x604884a8dd76d08an, -2, 0), // i=178
    new Dint(0xad4656ddf6fd070cn, 0x9ea10260fe452ba2n, -2, 0), // i=179
    new Dint(0xb0168457848f5f48n, 0xbb6f9fb246068d52n, -2, 0), // i=180
    new Dint(0xb2eaac6a67005513n, 0xf4b716f6fec8156bn, -2, 0) // i=181
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The approximations of the inverse of
   * `j / 2 ** 13`, for `8128 <= j <= 8256`, at index `j - 8128`: of 14 bits
   * each, and exactly `1` for `j` 8191 and 8192 (`_INVERSE_2_2`). There is no
   * rounding error here; the only approximation error is in
   * {@link #LOG_INV_2_2}.
   */
  static INVERSE_2_2 = Object.freeze([
    new Dint(0x8100000000000000n, 0x0n, 0, 0), // j=8128
    new Dint(0x80fc000000000000n, 0x0n, 0, 0), // j=8129
    new Dint(0x80f8000000000000n, 0x0n, 0, 0), // j=8130
    new Dint(0x80f4000000000000n, 0x0n, 0, 0), // j=8131
    new Dint(0x80f0000000000000n, 0x0n, 0, 0), // j=8132
    new Dint(0x80ec000000000000n, 0x0n, 0, 0), // j=8133
    new Dint(0x80e8000000000000n, 0x0n, 0, 0), // j=8134
    new Dint(0x80e4000000000000n, 0x0n, 0, 0), // j=8135
    new Dint(0x80e0000000000000n, 0x0n, 0, 0), // j=8136
    new Dint(0x80dc000000000000n, 0x0n, 0, 0), // j=8137
    new Dint(0x80d8000000000000n, 0x0n, 0, 0), // j=8138
    new Dint(0x80d4000000000000n, 0x0n, 0, 0), // j=8139
    new Dint(0x80d0000000000000n, 0x0n, 0, 0), // j=8140
    new Dint(0x80cc000000000000n, 0x0n, 0, 0), // j=8141
    new Dint(0x80c8000000000000n, 0x0n, 0, 0), // j=8142
    new Dint(0x80c4000000000000n, 0x0n, 0, 0), // j=8143
    new Dint(0x80c0000000000000n, 0x0n, 0, 0), // j=8144
    new Dint(0x80bc000000000000n, 0x0n, 0, 0), // j=8145
    new Dint(0x80b8000000000000n, 0x0n, 0, 0), // j=8146
    new Dint(0x80b4000000000000n, 0x0n, 0, 0), // j=8147
    new Dint(0x80b0000000000000n, 0x0n, 0, 0), // j=8148
    new Dint(0x80ac000000000000n, 0x0n, 0, 0), // j=8149
    new Dint(0x80a8000000000000n, 0x0n, 0, 0), // j=8150
    new Dint(0x80a4000000000000n, 0x0n, 0, 0), // j=8151
    new Dint(0x80a0000000000000n, 0x0n, 0, 0), // j=8152
    new Dint(0x809c000000000000n, 0x0n, 0, 0), // j=8153
    new Dint(0x8098000000000000n, 0x0n, 0, 0), // j=8154
    new Dint(0x8094000000000000n, 0x0n, 0, 0), // j=8155
    new Dint(0x8090000000000000n, 0x0n, 0, 0), // j=8156
    new Dint(0x808c000000000000n, 0x0n, 0, 0), // j=8157
    new Dint(0x8088000000000000n, 0x0n, 0, 0), // j=8158
    new Dint(0x8084000000000000n, 0x0n, 0, 0), // j=8159
    new Dint(0x8080000000000000n, 0x0n, 0, 0), // j=8160
    new Dint(0x807c000000000000n, 0x0n, 0, 0), // j=8161
    new Dint(0x8078000000000000n, 0x0n, 0, 0), // j=8162
    new Dint(0x8074000000000000n, 0x0n, 0, 0), // j=8163
    new Dint(0x8070000000000000n, 0x0n, 0, 0), // j=8164
    new Dint(0x806c000000000000n, 0x0n, 0, 0), // j=8165
    new Dint(0x8068000000000000n, 0x0n, 0, 0), // j=8166
    new Dint(0x8064000000000000n, 0x0n, 0, 0), // j=8167
    new Dint(0x8060000000000000n, 0x0n, 0, 0), // j=8168
    new Dint(0x805c000000000000n, 0x0n, 0, 0), // j=8169
    new Dint(0x8058000000000000n, 0x0n, 0, 0), // j=8170
    new Dint(0x8054000000000000n, 0x0n, 0, 0), // j=8171
    new Dint(0x8050000000000000n, 0x0n, 0, 0), // j=8172
    new Dint(0x804c000000000000n, 0x0n, 0, 0), // j=8173
    new Dint(0x8048000000000000n, 0x0n, 0, 0), // j=8174
    new Dint(0x8044000000000000n, 0x0n, 0, 0), // j=8175
    new Dint(0x8040000000000000n, 0x0n, 0, 0), // j=8176
    new Dint(0x803c000000000000n, 0x0n, 0, 0), // j=8177
    new Dint(0x8038000000000000n, 0x0n, 0, 0), // j=8178
    new Dint(0x8034000000000000n, 0x0n, 0, 0), // j=8179
    new Dint(0x8030000000000000n, 0x0n, 0, 0), // j=8180
    new Dint(0x802c000000000000n, 0x0n, 0, 0), // j=8181
    new Dint(0x8028000000000000n, 0x0n, 0, 0), // j=8182
    new Dint(0x8024000000000000n, 0x0n, 0, 0), // j=8183
    new Dint(0x8020000000000000n, 0x0n, 0, 0), // j=8184
    new Dint(0x801c000000000000n, 0x0n, 0, 0), // j=8185
    new Dint(0x8018000000000000n, 0x0n, 0, 0), // j=8186
    new Dint(0x8014000000000000n, 0x0n, 0, 0), // j=8187
    new Dint(0x8010000000000000n, 0x0n, 0, 0), // j=8188
    new Dint(0x800c000000000000n, 0x0n, 0, 0), // j=8189
    new Dint(0x8008000000000000n, 0x0n, 0, 0), // j=8190
    new Dint(0x8000000000000000n, 0x0n, 0, 0), // j=8191
    new Dint(0x8000000000000000n, 0x0n, 0, 0), // j=8192
    new Dint(0xfff4000000000000n, 0x0n, -1, 0), // j=8193
    new Dint(0xffec000000000000n, 0x0n, -1, 0), // j=8194
    new Dint(0xffe4000000000000n, 0x0n, -1, 0), // j=8195
    new Dint(0xffdc000000000000n, 0x0n, -1, 0), // j=8196
    new Dint(0xffd4000000000000n, 0x0n, -1, 0), // j=8197
    new Dint(0xffcc000000000000n, 0x0n, -1, 0), // j=8198
    new Dint(0xffc4000000000000n, 0x0n, -1, 0), // j=8199
    new Dint(0xffbc000000000000n, 0x0n, -1, 0), // j=8200
    new Dint(0xffb4000000000000n, 0x0n, -1, 0), // j=8201
    new Dint(0xffac000000000000n, 0x0n, -1, 0), // j=8202
    new Dint(0xffa4000000000000n, 0x0n, -1, 0), // j=8203
    new Dint(0xff9c000000000000n, 0x0n, -1, 0), // j=8204
    new Dint(0xff94000000000000n, 0x0n, -1, 0), // j=8205
    new Dint(0xff8c000000000000n, 0x0n, -1, 0), // j=8206
    new Dint(0xff84000000000000n, 0x0n, -1, 0), // j=8207
    new Dint(0xff7c000000000000n, 0x0n, -1, 0), // j=8208
    new Dint(0xff74000000000000n, 0x0n, -1, 0), // j=8209
    new Dint(0xff6c000000000000n, 0x0n, -1, 0), // j=8210
    new Dint(0xff64000000000000n, 0x0n, -1, 0), // j=8211
    new Dint(0xff5c000000000000n, 0x0n, -1, 0), // j=8212
    new Dint(0xff54000000000000n, 0x0n, -1, 0), // j=8213
    new Dint(0xff4c000000000000n, 0x0n, -1, 0), // j=8214
    new Dint(0xff44000000000000n, 0x0n, -1, 0), // j=8215
    new Dint(0xff3c000000000000n, 0x0n, -1, 0), // j=8216
    new Dint(0xff34000000000000n, 0x0n, -1, 0), // j=8217
    new Dint(0xff2c000000000000n, 0x0n, -1, 0), // j=8218
    new Dint(0xff24000000000000n, 0x0n, -1, 0), // j=8219
    new Dint(0xff1c000000000000n, 0x0n, -1, 0), // j=8220
    new Dint(0xff14000000000000n, 0x0n, -1, 0), // j=8221
    new Dint(0xff0c000000000000n, 0x0n, -1, 0), // j=8222
    new Dint(0xff04000000000000n, 0x0n, -1, 0), // j=8223
    new Dint(0xfefc000000000000n, 0x0n, -1, 0), // j=8224
    new Dint(0xfef4000000000000n, 0x0n, -1, 0), // j=8225
    new Dint(0xfeec000000000000n, 0x0n, -1, 0), // j=8226
    new Dint(0xfee4000000000000n, 0x0n, -1, 0), // j=8227
    new Dint(0xfedc000000000000n, 0x0n, -1, 0), // j=8228
    new Dint(0xfed4000000000000n, 0x0n, -1, 0), // j=8229
    new Dint(0xfecc000000000000n, 0x0n, -1, 0), // j=8230
    new Dint(0xfec4000000000000n, 0x0n, -1, 0), // j=8231
    new Dint(0xfebc000000000000n, 0x0n, -1, 0), // j=8232
    new Dint(0xfeb4000000000000n, 0x0n, -1, 0), // j=8233
    new Dint(0xfeac000000000000n, 0x0n, -1, 0), // j=8234
    new Dint(0xfea4000000000000n, 0x0n, -1, 0), // j=8235
    new Dint(0xfe9c000000000000n, 0x0n, -1, 0), // j=8236
    new Dint(0xfe98000000000000n, 0x0n, -1, 0), // j=8237
    new Dint(0xfe90000000000000n, 0x0n, -1, 0), // j=8238
    new Dint(0xfe88000000000000n, 0x0n, -1, 0), // j=8239
    new Dint(0xfe80000000000000n, 0x0n, -1, 0), // j=8240
    new Dint(0xfe78000000000000n, 0x0n, -1, 0), // j=8241
    new Dint(0xfe70000000000000n, 0x0n, -1, 0), // j=8242
    new Dint(0xfe68000000000000n, 0x0n, -1, 0), // j=8243
    new Dint(0xfe60000000000000n, 0x0n, -1, 0), // j=8244
    new Dint(0xfe58000000000000n, 0x0n, -1, 0), // j=8245
    new Dint(0xfe50000000000000n, 0x0n, -1, 0), // j=8246
    new Dint(0xfe48000000000000n, 0x0n, -1, 0), // j=8247
    new Dint(0xfe40000000000000n, 0x0n, -1, 0), // j=8248
    new Dint(0xfe38000000000000n, 0x0n, -1, 0), // j=8249
    new Dint(0xfe30000000000000n, 0x0n, -1, 0), // j=8250
    new Dint(0xfe28000000000000n, 0x0n, -1, 0), // j=8251
    new Dint(0xfe20000000000000n, 0x0n, -1, 0), // j=8252
    new Dint(0xfe18000000000000n, 0x0n, -1, 0), // j=8253
    new Dint(0xfe10000000000000n, 0x0n, -1, 0), // j=8254
    new Dint(0xfe08000000000000n, 0x0n, -1, 0), // j=8255
    new Dint(0xfe00000000000000n, 0x0n, -1, 0) // j=8256
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The approximations of
   * `-log(INVERSE_2_2[j - 8128])`, for `8128 <= j <= 8256`, at index
   * `j - 8128`, with error at most `2 ** -136` (absolute, attained for
   * `j = 8256`) and `2 ** -128` (relative, attained for `j = 8209`)
   * (`_LOG_INV_2_2`).
   */
  static LOG_INV_2_2 = Object.freeze([
    new Dint(0xff015358833c47e1n, 0xbb481c8ee141695an, -8, 1), // j=8128
    new Dint(0xfb0933b732572a6dn, 0x214cca3dd1d4796an, -8, 1), // j=8129
    new Dint(0xf710f492711d9d26n, 0xfbc7b38b17b2019n, -8, 1), // j=8130
    new Dint(0xf31895e84b1a6be6n, 0xb76782b9e88c84cbn, -8, 1), // j=8131
    new Dint(0xef2017b6cba9cf9an, 0x2dc85881664025b5n, -8, 1), // j=8132
    new Dint(0xeb2779fbfdf96874n, 0xce4ab4e678d0ed03n, -8, 1), // j=8133
    new Dint(0xe72ebcb5ed08382bn, 0xb60585f4c4bb6062n, -8, 1), // j=8134
    new Dint(0xe335dfe2a3a69c2bn, 0x59bcffe9d5650564n, -8, 1), // j=8135
    new Dint(0xdf3ce3802c7647cdn, 0x3602021fa93b1e18n, -8, 1), // j=8136
    new Dint(0xdb43c78c91ea3e8cn, 0x9944002534d09b3dn, -8, 1), // j=8137
    new Dint(0xd74a8c05de46ce3an, 0x87aa95782311a277n, -8, 1), // j=8138
    new Dint(0xd35130ea1ba18930n, 0xb88be10313a1303dn, -8, 1), // j=8139
    new Dint(0xcf57b63753e14083n, 0xad54bc31433dddban, -8, 1), // j=8140
    new Dint(0xcb5e1beb90bdfe33n, 0xe1b7d813e3f825e1n, -8, 1), // j=8141
    new Dint(0xc7646204dbc0ff5en, 0x14f8c1be7370f219n, -8, 1), // j=8142
    new Dint(0xc36a88813e44ae6an, 0xac27c5a6139cd30cn, -8, 1), // j=8143
    new Dint(0xbf708f5ec1749d3cn, 0x2d23a0744e00f594n, -8, 1), // j=8144
    new Dint(0xbb76769b6e4d7f5cn, 0xd235e25fb9644c31n, -8, 1), // j=8145
    new Dint(0xb77c3e354d9d242bn, 0x361ee0bcb5db0449n, -8, 1), // j=8146
    new Dint(0xb381e62a68027106n, 0x18660815da3d7963n, -8, 1), // j=8147
    new Dint(0xaf876e78c5ed5b77n, 0x39c357b6bfdf81b5n, -8, 1), // j=8148
    new Dint(0xab8cd71e6f9ee35dn, 0x5076c62c951204f6n, -8, 1), // j=8149
    new Dint(0xa79220196d290d15n, 0x146244d643f7fa2bn, -8, 1), // j=8150
    new Dint(0xa3974967c66edba1n, 0x62bb0f3208d9a1bbn, -8, 1), // j=8151
    new Dint(0x9f9c530783244ad2n, 0x7926e92808bd580dn, -8, 1), // j=8152
    new Dint(0x9ba13cf6aace496cn, 0x4819e620d5fcc068n, -8, 1), // j=8153
    new Dint(0x97a6073344c2b34bn, 0xdc494943d427214en, -8, 1), // j=8154
    new Dint(0x93aab1bb58284b8bn, 0xdf0805c4161e404cn, -8, 1), // j=8155
    new Dint(0x8faf3c8cebf6b6a8n, 0x2d615caaa0514c3cn, -8, 1), // j=8156
    new Dint(0x8bb3a7a606f674a0n, 0x85c60c12eca0aedcn, -8, 1), // j=8157
    new Dint(0x87b7f304afc0db1an, 0x4c207a522524f8den, -8, 1), // j=8158
    new Dint(0x83bc1ea6ecc00f81n, 0x64243e02c6215a4fn, -8, 1), // j=8159
    new Dint(0xff805515885e0250n, 0x435ab4da6a5bb48dn, -9, 1), // j=8160
    new Dint(0xf7882d5c7832c6ccn, 0x9e06fc84b6ea5e24n, -9, 1), // j=8161
    new Dint(0xef8fc61eb4b74f6en, 0x91ab122ee427cfb5n, -9, 1), // j=8162
    new Dint(0xe7971f584945efaen, 0x5f832513e3211643n, -9, 1), // j=8163
    new Dint(0xdf9e390540da5fben, 0x5e7b48cfeeb85aa8n, -9, 1), // j=8164
    new Dint(0xd7a51321a611b0c1n, 0xb36a9f58eb4ccd08n, -9, 1), // j=8165
    new Dint(0xcfabada9832a4101n, 0x3360751e43c7af35n, -9, 1), // j=8166
    new Dint(0xc7b20898e203b01en, 0x6fab78aca91193cbn, -9, 1), // j=8167
    new Dint(0xbfb823ebcc1ed344n, 0xeb432409cffdad8dn, -9, 1), // j=8168
    new Dint(0xb7bdff9e4a9da959n, 0x793b5acf3a336462n, -9, 1), // j=8169
    new Dint(0xafc39bac66434f27n, 0xc3ea2cd93f316b34n, -9, 1), // j=8170
    new Dint(0xa7c8f8122773f38dn, 0xfc679a28e9d9f212n, -9, 1), // j=8171
    new Dint(0x9fce14cb9634cba6n, 0xb20f215bd3b58c61n, -9, 1), // j=8172
    new Dint(0x97d2f1d4ba2c06f0n, 0xd1aacedcefe9d377n, -9, 1), // j=8173
    new Dint(0x8fd78f299aa0c375n, 0xcbef6fac33691e95n, -9, 1), // j=8174
    new Dint(0x87dbecc63e7b01edn, 0xe2f1775134c8da75n, -9, 1), // j=8175
    new Dint(0xffc0154d588733c5n, 0x3c742a7c76356396n, -10, 1), // j=8176
    new Dint(0xefc7d18dd4485b9en, 0xca47c52b7d7ffce2n, -10, 1), // j=8177
    new Dint(0xdfcf0e45fbce3e80n, 0x7e4cfbd830393b88n, -10, 1), // j=8178
    new Dint(0xcfd5cb6dd9ef05ddn, 0x7370ae83f9e72748n, -10, 1), // j=8179
    new Dint(0xbfdc08fd78c229b9n, 0xe6dbb624f9739782n, -10, 1), // j=8180
    new Dint(0xafe1c6ece1a058ddn, 0x97fa2fd0c9dc723en, -10, 1), // j=8181
    new Dint(0x9fe705341d236102n, 0x7199cd06ae5d39b3n, -10, 1), // j=8182
    new Dint(0x8febc3cb332616ffn, 0x7b6d1248c3e1fd40n, -10, 1), // j=8183
    new Dint(0xffe0055455887de0n, 0x26828c92649a3a39n, -11, 1), // j=8184
    new Dint(0xdfe7839214b4e8aen, 0xda6959f7f0e01bf0n, -11, 1), // j=8185
    new Dint(0xbfee023faf0c2480n, 0xb47505bfa5a03b06n, -11, 1), // j=8186
    new Dint(0x9ff3814d2e4a36b2n, 0xa8740b91c95df537n, -11, 1), // j=8187
    new Dint(0xfff0015535588833n, 0x3c56c598c659c2a3n, -12, 1), // j=8188
    new Dint(0xbff7008ff5e0c257n, 0x379eba7e6465ff63n, -12, 1), // j=8189
    new Dint(0xfff8005551558885n, 0xde026e271ee0549dn, -13, 1), // j=8190
    new Dint(0x0n, 0x0n, 127, 1), // j=8191
    new Dint(0x0n, 0x0n, 127, 1), // j=8192
    new Dint(0xc004802401440c26n, 0xdfeb485085f6f454n, -13, 0), // j=8193
    new Dint(0xa00640535a37a37an, 0x6bc1e20eac8448b4n, -12, 0), // j=8194
    new Dint(0xe00c40e4bd6e4efdn, 0xc72446cc1bf728bdn, -12, 0), // j=8195
    new Dint(0x900a20f319a3e273n, 0x569b26aaa485ea5cn, -11, 0), // j=8196
    new Dint(0xb00f21bbe3e388een, 0x5f69768284463b9bn, -11, 0), // j=8197
    new Dint(0xd01522dcc4f87991n, 0x14d9d76196d8043an, -11, 0), // j=8198
    new Dint(0xf01c2465c5e61b6fn, 0x661e135f49a47c40n, -11, 0), // j=8199
    new Dint(0x881213337898871en, 0x9a31ba0cbc030353n, -10, 0), // j=8200
    new Dint(0x98169478296fad41n, 0x7ad1e9c315328f7en, -10, 0), // j=8201
    new Dint(0xa81b9608fc3c50ecn, 0xf105b66ec4703eden, -10, 0), // j=8202
    new Dint(0xb82117edf8832797n, 0xd6aef30cd312169an, -10, 0), // j=8203
    new Dint(0xc8271a2f2689e388n, 0xe6e2acf8f4d4c24an, -10, 0), // j=8204
    new Dint(0xd82d9cd48f574c00n, 0x28bb3cd9f2a65fb5n, -10, 0), // j=8205
    new Dint(0xe8349fe63cb35564n, 0x224a96f5a7471c46n, -10, 0), // j=8206
    new Dint(0xf83c236c39273972n, 0xd462b63756c87e80n, -10, 0), // j=8207
    new Dint(0x842213b747fec7bbn, 0x3ff51287882500edn, -9, 0), // j=8208
    new Dint(0x8c2655faa6a1323fn, 0x1ab9679b55f78a6bn, -9, 0), // j=8209
    new Dint(0x942ad8843ee1a9cdn, 0x17e4b7ac6c600cb4n, -9, 0), // j=8210
    new Dint(0x9c2f9b581787cf0dn, 0xfd1a09c848e3950en, -9, 0), // j=8211
    new Dint(0xa4349e7a37bc21edn, 0x318b2ddd9d0a33b4n, -9, 0), // j=8212
    new Dint(0xac39e1eea7080dbcn, 0x9dd91e52c79fd070n, -9, 0), // j=8213
    new Dint(0xb43f65b96d55f55an, 0x72de1d99ce252efdn, -9, 0), // j=8214
    new Dint(0xbc4529de92f13f58n, 0xd7bd1d62ef25480dn, -9, 0), // j=8215
    new Dint(0xc44b2e6220866227n, 0x7f921124f1ecb59en, -9, 0), // j=8216
    new Dint(0xcc5173481f22f03fn, 0x271ee1cd6d5cdf9en, -9, 0), // j=8217
    new Dint(0xd457f8949835a44en, 0xfad0cc8b5faea8ccn, -9, 0), // j=8218
    new Dint(0xdc5ebe4b958e6d6bn, 0xe57a0acb9d5cd4dfn, -9, 0), // j=8219
    new Dint(0xe465c471215e7b41n, 0xc81bb5a8d789f444n, -9, 0), // j=8220
    new Dint(0xec6d0b0946384a46n, 0x9b1beb40437575f5n, -9, 0), // j=8221
    new Dint(0xf47492180f0fafefn, 0x7944509046652d99n, -9, 0), // j=8222
    new Dint(0xfc7c59a18739e6e7n, 0x94e51ebff53a2f15n, -9, 0), // j=8223
    new Dint(0x824230d4dd36cda4n, 0x8bbc7f765b13ebben, -8, 0), // j=8224
    new Dint(0x8646551a5a617b6bn, 0xf61305ef7390939cn, -8, 0), // j=8225
    new Dint(0x8a4a99a34159d69fn, 0x3abc32a78afd4b7bn, -8, 0), // j=8226
    new Dint(0x8e4efe71988d8426n, 0x17596a598cb29436n, -8, 0), // j=8227
    new Dint(0x92538387669afa1bn, 0x1c890bee9a9d743cn, -8, 0), // j=8228
    new Dint(0x965828e6b25185ecn, 0xeaafbd07b543145dn, -8, 0), // j=8229
    new Dint(0x9a5cee9182b15280n, 0x6517bc4112d64b17n, -8, 0), // j=8230
    new Dint(0x9e61d489deeb6e53n, 0xdb94a1dfd653d3a5n, -8, 0), // j=8231
    new Dint(0xa266dad1ce61d1a3n, 0x2ada01ce7ed36080n, -8, 0), // j=8232
    new Dint(0xa66c016b58a7648cn, 0xd3b36c029ea7bb5dn, -8, 0), // j=8233
    new Dint(0xaa71485885800538n, 0x94c529f32403828n, -8, 0), // j=8234
    new Dint(0xae76af9b5ce08dfbn, 0xb6b6676248bba139n, -8, 0), // j=8235
    new Dint(0xb27c3735e6eedb86n, 0x7bdd0c2a9c7a679an, -8, 0), // j=8236
    new Dint(0xb47f0724b1906935n, 0x23deb274e953a259n, -8, 0), // j=8237
    new Dint(0xb884bf4697559ffan, 0xdae7e343fa859415n, -8, 0), // j=8238
    new Dint(0xbc8a97c544fdd5ebn, 0x17759bff5c717993n, -8, 0), // j=8239
    new Dint(0xc09090a2c35aa070n, 0x52e7e4dde874dacen, -8, 0), // j=8240
    new Dint(0xc496a9e11b6eb30cn, 0xa88971f8277a4d11n, -8, 0), // j=8241
    new Dint(0xc89ce382566de587n, 0x269de85f0df92588n, -8, 0), // j=8242
    new Dint(0xcca33d887dbd3a1an, 0x180d255422c3377cn, -8, 0), // j=8243
    new Dint(0xd0a9b7f59af2e3a2n, 0x46da70925ee85c05n, -8, 0), // j=8244
    new Dint(0xd4b052cbb7d64bcfn, 0x37968ceafaf7b453n, -8, 0), // j=8245
    new Dint(0xd8b70e0cde601954n, 0x5dfba4cfdd38a059n, -8, 0), // j=8246
    new Dint(0xdcbde9bb18ba361bn, 0x4ae21abe75d5a19bn, -8, 0), // j=8247
    new Dint(0xe0c4e5d8713fd576n, 0xd3bd4fd98a1e6fe5n, -8, 0), // j=8248
    new Dint(0xe4cc0266f27d7a57n, 0x33cf7d5ebfb93ad3n, -8, 0), // j=8249
    new Dint(0xe8d33f68a730fd7fn, 0x2743c805a4928087n, -8, 0), // j=8250
    new Dint(0xecda9cdf9a4993ban, 0x5dbeb9795455a5n, -8, 0), // j=8251
    new Dint(0xf0e21acdd6e7d412n, 0xb6ed80852ae6fd63n, -8, 0), // j=8252
    new Dint(0xf4e9b935685dbe0bn, 0xf237cff1acb306b3n, -8, 0), // j=8253
    new Dint(0xf8f178185a2ebfd9n, 0xd81648249cece4cn, -8, 0), // j=8254
    new Dint(0xfcf95778b80fbc98n, 0x176cd56887ac7fe9n, -8, 0), // j=8255
    new Dint(0x8080abac46f38946n, 0x662d417ced007a46n, -7, 0) // j=8256
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The 128-bit nearest approximations of
   * `2 ** (i / 64)`, for `0 <= i < 64`, with error at most `2 ** -128`, both
   * absolute and relative (`T1_2`).
   */
  static T1_2 = Object.freeze([
    new Dint(0x8000000000000000n, 0x0n, 0, 0),
    new Dint(0x8164d1f3bc030773n, 0x7be56527bd14def5n, 0, 0),
    new Dint(0x82cd8698ac2ba1d7n, 0x3e2a475b46520bffn, 0, 0),
    new Dint(0x843a28c3acde4046n, 0x1af92eca13fd1582n, 0, 0),
    new Dint(0x85aac367cc487b14n, 0xc5c95b8c2154c1b2n, 0, 0),
    new Dint(0x871f61969e8d1010n, 0x3a1727c57b52a956n, 0, 0),
    new Dint(0x88980e8092da8527n, 0x5df8d76c98c67563n, 0, 0),
    new Dint(0x8a14d575496efd9an, 0x80ca1d92c3680c2n, 0, 0),
    new Dint(0x8b95c1e3ea8bd6e6n, 0xfbe4628758a53c90n, 0, 0),
    new Dint(0x8d1adf5b7e5ba9e5n, 0xb4c7b4968e41ad36n, 0, 0),
    new Dint(0x8ea4398b45cd53c0n, 0x2dc0144c8783d4c6n, 0, 0),
    new Dint(0x9031dc431466b1dcn, 0x775814a8494e87e2n, 0, 0),
    new Dint(0x91c3d373ab11c336n, 0xfd6d8e0ae5ac9d8n, 0, 0),
    new Dint(0x935a2b2f13e6e92bn, 0xd339940e9d924ee7n, 0, 0),
    new Dint(0x94f4efa8fef70961n, 0x2e8afad12551de54n, 0, 0),
    new Dint(0x96942d3720185a00n, 0x48ea9b683a9c22c5n, 0, 0),
    new Dint(0x9837f0518db8a96fn, 0x46ad23182e42f6f6n, 0, 0),
    new Dint(0x99e0459320b7fa64n, 0xe43086cb34b5fcafn, 0, 0),
    new Dint(0x9b8d39b9d54e5538n, 0xa2a817a2a3cc3f1fn, 0, 0),
    new Dint(0x9d3ed9a72cffb750n, 0xde494cf050e99b0bn, 0, 0),
    new Dint(0x9ef5326091a111adn, 0xa0911f09ebb9fdd1n, 0, 0),
    new Dint(0xa0b0510fb9714fc2n, 0x192dc79edb0fd9a9n, 0, 0),
    new Dint(0xa27043030c496818n, 0x9b7a04ef80cfdea8n, 0, 0),
    new Dint(0xa43515ae09e6809en, 0xd1db4831781e1efn, 0, 0),
    new Dint(0xa5fed6a9b15138ean, 0x1cbd7f621710701bn, 0, 0),
    new Dint(0xa7cd93b4e9653569n, 0x9ec5b4d5039f72afn, 0, 0),
    new Dint(0xa9a15ab4ea7c0ef8n, 0x541e24ec3531fa73n, 0, 0),
    new Dint(0xab7a39b5a93ed337n, 0x658023b2759e0079n, 0, 0),
    new Dint(0xad583eea42a14ac6n, 0x4980a8c8f59a2ec4n, 0, 0),
    new Dint(0xaf3b78ad690a4374n, 0xdf26101ccbb35033n, 0, 0),
    new Dint(0xb123f581d2ac258fn, 0x87d037e96d215d8en, 0, 0),
    new Dint(0xb311c412a9112489n, 0x3ecf14dc798a519cn, 0, 0),
    new Dint(0xb504f333f9de6484n, 0x597d89b3754abe9fn, 0, 0),
    new Dint(0xb6fd91e328d17791n, 0x7165f0ddd541a5an, 0, 0),
    new Dint(0xb8fbaf4762fb9ee9n, 0x1b879778566b65a2n, 0, 0),
    new Dint(0xbaff5ab2133e45fbn, 0x74d519d24593838cn, 0, 0),
    new Dint(0xbd08a39f580c36ben, 0xa8811fb66d0faf7an, 0, 0),
    new Dint(0xbf1799b67a731082n, 0xe815d0abcbf0b851n, 0, 0),
    new Dint(0xc12c4cca66709456n, 0x7c457d59a50087b5n, 0, 0),
    new Dint(0xc346ccda24976407n, 0x20ec856128b83a42n, 0, 0),
    new Dint(0xc5672a115506daddn, 0x3e2ad0c964dd9f37n, 0, 0),
    new Dint(0xc78d74c8abb9b15cn, 0xc13a2e3976c0277en, 0, 0),
    new Dint(0xc9b9bd866e2f27a2n, 0x80e1f92a0511697en, 0, 0),
    new Dint(0xcbec14fef2727c5cn, 0xf4907c8f45ebf6ddn, 0, 0),
    new Dint(0xce248c151f8480e3n, 0xe235838f95f2c6edn, 0, 0),
    new Dint(0xd06333daef2b2594n, 0xd6d45c6559a4d502n, 0, 0),
    new Dint(0xd2a81d91f12ae45an, 0x12248e57c3de4028n, 0, 0),
    new Dint(0xd4f35aabcfedfa1fn, 0x5921deffa6262c5bn, 0, 0),
    new Dint(0xd744fccad69d6af4n, 0x39a68bb9902d3fden, 0, 0),
    new Dint(0xd99d15c278afd7b5n, 0xfe873deca3e12bacn, 0, 0),
    new Dint(0xdbfbb797daf23755n, 0x3d840d5a9e29aa64n, 0, 0),
    new Dint(0xde60f4825e0e9123n, 0xdd07a2d9e8466859n, 0, 0),
    new Dint(0xe0ccdeec2a94e111n, 0x65895048dd333can, 0, 0),
    new Dint(0xe33f8972be8a5a51n, 0x9bfe90795980eedn, 0, 0),
    new Dint(0xe5b906e77c8348a8n, 0x1e5e8f4a4edbb0edn, 0, 0),
    new Dint(0xe8396a503c4bdc68n, 0x791790d0ac70c7den, 0, 0),
    new Dint(0xeac0c6e7dd24392en, 0xd02d75b3706e54fbn, 0, 0),
    new Dint(0xed4f301ed9942b84n, 0x600d2db6a64bfb12n, 0, 0),
    new Dint(0xefe4b99bdcdaf5cbn, 0x46561cf6948db913n, 0, 0),
    new Dint(0xf281773c59ffb139n, 0xe8980a9cc8f47a4bn, 0, 0),
    new Dint(0xf5257d152486cc2cn, 0x7b9d0c7aed980fc3n, 0, 0),
    new Dint(0xf7d0df730ad13bb8n, 0xfe90d496d60fb6ebn, 0, 0),
    new Dint(0xfa83b2db722a033an, 0x7c25bb14315d7fcdn, 0, 0),
    new Dint(0xfd3e0c0cf486c174n, 0x853f3a5931e0ee03n, 0, 0)
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The 128-bit nearest approximations of
   * `2 ** (i / 2 ** 12)`, for `0 <= i < 64`, with error at most `2 ** -128`,
   * both absolute and relative (`T2_2`).
   */
  static T2_2 = Object.freeze([
    new Dint(0x8000000000000000n, 0x0n, 0, 0),
    new Dint(0x80058baf7fee3b5dn, 0x1c718b38e549cb93n, 0, 0),
    new Dint(0x800b179c82028fd0n, 0x945e54e2ae18f2f0n, 0, 0),
    new Dint(0x8010a3c708e73282n, 0x2b96d62d51c15a07n, 0, 0),
    new Dint(0x8016302f17467628n, 0x3690dfe44d11d008n, 0, 0),
    new Dint(0x801bbcd4afcacb08n, 0xe23a986bd3e626f0n, 0, 0),
    new Dint(0x802149b7d51ebefbn, 0x7bdbadbc888aeb29n, 0, 0),
    new Dint(0x8026d6d889ecfd69n, 0xb904bbfb40d3a2b7n, 0, 0),
    new Dint(0x802c6436d0e04f50n, 0xff8ce94a6797b3cen, 0, 0),
    new Dint(0x8031f1d2aca39b43n, 0xad9db772901d96b6n, 0, 0),
    new Dint(0x80377fac1fe1e56an, 0x61cd0bffd7cfc683n, 0, 0),
    new Dint(0x803d0dc32d464f85n, 0x43456f71b96affd4n, 0, 0),
    new Dint(0x80429c17d77c18edn, 0x49fc841afba9c3c6n, 0, 0),
    new Dint(0x80482aaa212e9e95n, 0x86f7b54f6c45c85en, 0, 0),
    new Dint(0x804db97a0d095b0cn, 0x6c9f1f7d1efcfe68n, 0, 0),
    new Dint(0x805348879db7e67dn, 0x171eb1ceef1d1f28n, 0, 0),
    new Dint(0x8058d7d2d5e5f6b0n, 0x94d589f608ee4aa2n, 0, 0),
    new Dint(0x805e675bb83f5f0fn, 0x2ed38ab8472b2144n, 0, 0),
    new Dint(0x8063f722477010a1n, 0xb1652de1378af1a1n, 0, 0),
    new Dint(0x8069872686241a12n, 0xb4ad9233a0390cadn, 0, 0),
    new Dint(0x806f17687707a7afn, 0xe54ec5f966eb1872n, 0, 0),
    new Dint(0x8074a7e81cc7036bn, 0x4d204ecfc11f4aabn, 0, 0),
    new Dint(0x807a38a57a0e94dcn, 0x9bf3ef4d9be2d1e4n, 0, 0),
    new Dint(0x807fc9a0918ae142n, 0x7068ab2230585d13n, 0, 0),
    new Dint(0x80855ad965e88b83n, 0xa0cc0a49c10ea66bn, 0, 0),
    new Dint(0x808aec4ff9d45430n, 0x84099bf6830f2768n, 0, 0),
    new Dint(0x80907e044ffb1984n, 0x3aa8b9cbbc65a8abn, 0, 0),
    new Dint(0x80960ff66b09d765n, 0xf7d88c0928ba3947n, 0, 0),
    new Dint(0x809ba2264dada76an, 0x4a8a4f44bb703db6n, 0, 0),
    new Dint(0x80a13493fa93c0d4n, 0x6699dc50dd96b774n, 0, 0),
    new Dint(0x80a6c73f74697897n, 0x6e0472ed4ccfa2e0n, 0, 0),
    new Dint(0x80ac5a28bddc4157n, 0xba2dc7e0c72e51ban, 0, 0),
    new Dint(0x80b1ed4fd999ab6cn, 0x25335719b6e6fd20n, 0, 0),
    new Dint(0x80b780b4ca4f64dfn, 0x534dfa7417846aa4n, 0, 0),
    new Dint(0x80bd145792ab3970n, 0xfc41c5c2d5336cccn, 0, 0),
    new Dint(0x80c2a838355b1297n, 0x34dc28baed8f3fden, 0, 0),
    new Dint(0x80c83c56b50cf77fn, 0xb880575ea03548c1n, 0, 0),
    new Dint(0x80cdd0b3146f0d11n, 0x32c1f98704428c71n, 0, 0),
    new Dint(0x80d3654d562f95ecn, 0x890e222a5eb95372n, 0, 0),
    new Dint(0x80d8fa257cfcf26en, 0x24628efd9ca9d59bn, 0, 0),
    new Dint(0x80de8f3b8b85a0afn, 0x3b13310f5ad57fb1n, 0, 0),
    new Dint(0x80e4248f84783c87n, 0x1a9dfefaeb616564n, 0, 0),
    new Dint(0x80e9ba216a837f8cn, 0x718d1151d109bf98n, 0, 0),
    new Dint(0x80ef4ff140564116n, 0x996709da2e25f04cn, 0, 0),
    new Dint(0x80f4e5ff089f763en, 0xe0adc640acaa6b0bn, 0, 0),
    new Dint(0x80fa7c4ac60e31e1n, 0xd4eb5edc6b341283n, 0, 0),
    new Dint(0x810012d47b51a4a0n, 0x8ccd7223820719e3n, 0, 0),
    new Dint(0x8105a99c2b191ce1n, 0xf24ebd6eb9ca4292n, 0, 0),
    new Dint(0x810b40a1d81406d4n, 0xcef03ab14a66550n, 0, 0),
    new Dint(0x8110d7e584f1ec6dn, 0x4bf94297d1519822n, 0, 0),
    new Dint(0x81166f673462756dn, 0xd0d8372f966cf15en, 0, 0),
    new Dint(0x811c0726e9156760n, 0xb97931db7b7be2ecn, 0, 0),
    new Dint(0x81219f24a5baa59dn, 0x6abd3b0eab9c7048n, 0, 0),
    new Dint(0x812737606d023148n, 0xdaf888e96508151an, 0, 0),
    new Dint(0x812ccfda419c2956n, 0xdc8046821f46122en, 0, 0),
    new Dint(0x813268922638ca8bn, 0x6846ad73a8d9027fn, 0, 0),
    new Dint(0x813801881d886f7bn, 0xe885724f14131287n, 0, 0),
    new Dint(0x813d9abc2a3b9090n, 0x83768490519df895n, 0, 0),
    new Dint(0x8143342e4f02c405n, 0x661b22b45e25de18n, 0, 0),
    new Dint(0x8148cdde8e8ebdecn, 0xf11430fef78c6een, 0, 0),
    new Dint(0x814e67cceb90502cn, 0x99775205944eadc4n, 0, 0),
    new Dint(0x815401f968b86a87n, 0x7de463a40d18261n, 0, 0),
    new Dint(0x81599c6408b81a94n, 0x8f4a0b6748df7960n, 0, 0),
    new Dint(0x815f370cce408bc8n, 0xe2404468cfe5ab9fn, 0, 0)
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The coefficients of a polynomial of degree 9
   * with no constant coefficient, made by Sollya, which approximates
   * `log(1 + z)` for `|z| < 0.0001221`, those of the greatest degree first,
   * with relative error at most `2 ** -128.316` (`P_2`).
   */
  static P_2 = Object.freeze([
    new Dint(0xe38e3954a09e560en, 0x0n, -4, 0),
    new Dint(0x800000399d09d767n, 0x0n, -3, 1),
    new Dint(0x9249249249248676n, 0x0n, -3, 0),
    new Dint(0xaaaaaaaaaaaa9fddn, 0x0n, -3, 1),
    new Dint(0xccccccccccccccccn, 0xcccdc5fe0ef93b8dn, -3, 0),
    new Dint(0x8000000000000000n, 0x600135b960d8n, -2, 1),
    new Dint(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaaaa77b5en, -2, 0),
    new Dint(0xffffffffffffffffn, 0xfffffffffffe33can, -2, 1),
    new Dint(0x8000000000000000n, 0x0n, 0, 0)
  ]);

  /**
   * @type {ReadonlyArray<Dint>} The coefficients of a polynomial of degree 7,
   * made by Sollya, which approximates `exp(z)` for `|z| < 0.00016923`, those
   * of the greatest degree first, with relative error at most `2 ** -122.415`
   * (`Q_2`).
   */
  static Q_2 = Object.freeze([
    new Dint(0xd00d00cd98416862n, 0x0n, -13, 0),
    new Dint(0xb60b60b932146a54n, 0x0n, -10, 0),
    new Dint(0x8888888888888897n, 0x0n, -7, 0),
    new Dint(0xaaaaaaaaaaaaaaa3n, 0x0n, -5, 0),
    new Dint(0xaaaaaaaaaaaaaaaan, 0xaaaaaa6a1e0776aen, -3, 0),
    new Dint(0x8000000000000000n, 0xc06f3cd29n, -1, 0),
    new Dint(0x8000000000000000n, 0x88n, 0, 0),
    new Dint(0xffffffffffffffffn, 0xffffffffffffffd0n, -1, 0)
  ]);

  /**
   * Converts a `number` which is not zero, exactly, its low 64 bits being
   * `0`: `dint_fromd()`.
   *
   * @param {number} x The number, finite and not zero.
   * @returns {Dint} The value.
   */
  static fromNumber(x) {
    const bits = FloatBits.bits(x);
    const e    = Number((bits >> 52n) & 0x7ffn);
    const m    = (bits & 0xf_ffff_ffff_ffffn)
      + ((e !== 0) ? 0x10_0000_0000_0000n : 0n);

    // `|x| = 2 ** (e - 1023 - 52) * m`.
    const t = FloatBits.leadingZeros64(m);

    return new Dint(
      (m << BigInt(t)) & Dint.#M64, 0n,
      e - 0x3ff - ((t > 11) ? (t - 12) : 0),
      (x < 0) ? 1 : 0);
  }

  /**
   * Compares the magnitudes of two values: `cmp_dint_abs()`.
   *
   * @param {Dint} a The one value.
   * @param {Dint} b The other value.
   * @returns {number} `-1`, `0`, or `1`, as `|a|` is less than, equal to,
   *   or greater than `|b|`.
   */
  static #compareAbs(a, b) {
    if (a.#hi === 0n) {
      return (b.#hi === 0n) ? 0 : -1;
    } else if (b.#hi === 0n) {
      return 1;
    } else if (a.#ex !== b.#ex) {
      return (a.#ex > b.#ex) ? 1 : -1;
    }

    const ar = a.r;
    const br = b.r;

    if (ar === br) {
      return 0;
    }

    return (ar > br) ? 1 : -1;
  }

  /**
   * Compares the magnitudes of two values, by their exponents and high 64
   * bits only: `cmp_dint_11()`.
   *
   * @param {Dint} a The one value.
   * @param {Dint} b The other value.
   * @returns {number} `-1`, `0`, or `1`.
   */
  static #compareAbs11(a, b) {
    if (a.#ex !== b.#ex) {
      return (a.#ex > b.#ex) ? 1 : -1;
    } else if (a.#hi === b.#hi) {
      return 0;
    }

    return (a.#hi > b.#hi) ? 1 : -1;
  }

  /**
   * Makes a value from its whole significand.
   *
   * @param {bigint} r The significand, 128 bits.
   * @param {number} ex The exponent.
   * @param {number} sgn The sign.
   * @returns {Dint} The value.
   */
  static #fromR(r, ex, sgn) {
    return new Dint(r >> 64n, r & Dint.#M64, ex, sgn);
  }

  /**
   * Counts the leading zero bits of a 128-bit unsigned integer which is not
   * zero, as C's `__builtin_clzll()` of its high half does, and of its low
   * half where the high one is zero.
   *
   * @param {bigint} u The integer.
   * @returns {number} The count.
   */
  static #leadingZeros128(u) {
    const high = u >> 64n;

    return (high !== 0n)
      ? FloatBits.leadingZeros64(high)
      : 64 + FloatBits.leadingZeros64(u & Dint.#M64);
  }

  static {
    Object.freeze(this);
  }
}
