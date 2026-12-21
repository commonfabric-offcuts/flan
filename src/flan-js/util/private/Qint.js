import { FloatBits } from '#p/FloatBits';

/**
 * A number with a 256-bit significand, CORE-MATH's `qint64_t`, with which
 * `FloatPow` computes the third phase of a power: the value
 * `(-1) ** sgn * (hh + hl / 2 ** 64 + lh / 2 ** 128 + ll / 2 ** 192) *
 * 2 ** (ex - 63)`, of four 64-bit limbs, held as two 128-bit halves `rh`
 * (`hh` and `hl`) and `rl` (`lh` and `ll`), with the significand normalized
 * (`hh`'s top bit set) except in zero. Its operations truncate as
 * CORE-MATH's do, bit for bit, since the bounds of the proof of the power
 * function are bounds on these operations' errors.
 *
 * Based on CORE-MATH's `src/binary64/pow/qint.h` (and `qint_fromd()`,
 * `qint_toi()`, `subnormalize_qint()`, and `qint_tod()` of `pow.h`, for
 * rounding to nearest only), by Tom Hubrecht and Paul Zimmermann, MIT license
 * (see `FloatPow`): each method names the function it ports, and keeps
 * its structure. The 64-bit and 128-bit unsigned integers of C are `bigint`s
 * here, reduced modulo `2n ** 64n` or `2n ** 128n` wherever C's arithmetic
 * wraps.
 */
export class Qint {
  /** @type {bigint} The high 128 bits of the significand. */
  #rh;

  /** @type {bigint} The low 128 bits of the significand. */
  #rl;

  /** @type {number} The exponent. */
  #ex;

  /** @type {number} The sign: `0` for positive, `1` for negative. */
  #sgn;

  /**
   * Constructs an instance.
   *
   * @param {bigint} rh The high 128 bits of the significand.
   * @param {bigint} rl The low 128 bits of the significand.
   * @param {number} ex The exponent.
   * @param {number} sgn The sign: `0` for positive, `1` for negative.
   */
  constructor(rh, rl, ex, sgn) {
    this.#rh  = rh;
    this.#rl  = rl;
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

  /** @returns {bigint} The first (highest) limb of the significand. */
  get hh() {
    return this.#rh >> 64n;
  }

  /** @returns {bigint} The second limb of the significand. */
  get hl() {
    return this.#rh & Qint.#M64;
  }

  /** @returns {bigint} The third limb of the significand. */
  get lh() {
    return this.#rl >> 64n;
  }

  /** @returns {bigint} The fourth (lowest) limb of the significand. */
  get ll() {
    return this.#rl & Qint.#M64;
  }

  /** @returns {bigint} The high 128 bits of the significand. */
  get rh() {
    return this.#rh;
  }

  /** @returns {bigint} The low 128 bits of the significand. */
  get rl() {
    return this.#rl;
  }

  /** @returns {number} The sign: `0` for positive, `1` for negative. */
  get sgn() {
    return this.#sgn;
  }

  /**
   * The sum of this value and another, with error at most 2 units in the
   * last place of the 256 bits, and exact where Sterbenz's lemma applies:
   * `add_qint()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The sum.
   */
  add(other) {
    const a = /** @type {Qint} */ (this);
    const b = other;

    if ((a.#rh === 0n) && (a.#rl === 0n)) {
      return b;
    } else if ((b.#rh === 0n) && (b.#rl === 0n)) {
      return a;
    }

    switch (Qint.#compareAbs(a, b)) {
      case 0: {
        if (a.#sgn !== b.#sgn) {
          return Qint.ZERO;
        }

        return new Qint(a.#rh, a.#rl, a.#ex + 1, a.#sgn);
      }

      case -1: {
        return b.add(a);
      }
    }

    // From here on, `|a| > |b|`.

    const M128 = Qint.#M128;
    const k    = a.#ex - b.#ex;
    let   ah   = a.#rh;
    let   al   = a.#rl;
    let   bh   = b.#rh;
    let   bl   = b.#rl;

    if (k > 0) {
      if (k >= 128) {
        bl = (k < 256) ? (bh >> BigInt(k - 128)) : 0n;
        bh = 0n;
      } else {
        bl = (bl >> BigInt(k)) | ((bh << BigInt(128 - k)) & M128);
        bh >>= BigInt(k);
      }
    }

    // Now `(ah, al) + (bh, bl)`, with error at most 1 unit in the last place,
    // for the part of `(bh, bl)` shifted out.

    let ex = a.#ex;
    let ch;
    let cl;

    if (a.#sgn !== b.#sgn) {
      // The signs differ: `C = A + (-B)`.
      [ch, cl] = Qint.#subtract256(ah, al, bh, bl);

      // `C` is not 0, since `|a| > |b|`.
      let shift = Qint.#leadingZeros256(ch, cl);

      // If `shift` is 0 or 1, the error is at most 2 units in the last place.
      if (shift > 0) {
        // Shifts `A` left by `shift` bits, and `B` left by `shift - k`.
        if (shift >= 128) {
          ah = (al << BigInt(shift - 128)) & M128;
          al = 0n;
        } else {
          ah = ((ah << BigInt(shift)) | (al >> BigInt(128 - shift))) & M128;
          al = (al << BigInt(shift)) & M128;
        }

        const sh = shift - k;

        bh = b.#rh;
        bl = b.#rl;

        if (sh >= 0) {
          if (sh >= 128) {
            bh = (bl << BigInt(sh - 128)) & M128;
            bl = 0n;
          } else if (sh > 0) {
            bh = ((bh << BigInt(sh)) | (bl >> BigInt(128 - sh))) & M128;
            bl = (bl << BigInt(sh)) & M128;
          }
        } else {
          // Shifts `b` right by `-sh` bits.
          const j = -sh;

          if (j >= 128) {
            bl = bh >> BigInt(j - 128);
            bh = 0n;
          } else {
            bl = ((bh << BigInt(128 - j)) & M128) | (bl >> BigInt(j));
            bh >>= BigInt(j);
          }
        }

        ex -= shift;
        [ch, cl] = Qint.#subtract256(ah, al, bh, bl);

        // `C` is not 0, since `|a| > |b|`.
        shift = Qint.#leadingZeros256(ch, cl);
      }

      if (shift !== 0) {
        ch = ((ch << BigInt(shift)) | (cl >> BigInt(128 - shift))) & M128;
        cl = (cl << BigInt(shift)) & M128;
      }

      ex -= shift;
    } else {
      // The addition, with error at most 1 unit in the last place.
      ch = ah + bh;
      cl = al + bl;

      let carry = Number(ch >> 128n);

      ch &= M128;

      if ((cl >> 128n) !== 0n) {
        cl &= M128;
        ch = (ch + 1n) & M128;

        if (ch === 0n) {
          carry++;
        }
      }

      if (carry !== 0) {
        cl = ((ch << 127n) & M128) | (cl >> 1n);
        ch = (1n << 127n) | (ch >> 1n);
        ex++;
      }
    }

    return new Qint(ch, cl, ex, a.#sgn);
  }

  /**
   * The sum of this value and another, as {@link #add} gives it but for
   * considering only the high 128 bits of each, with error at most 2 units
   * in the last place of those 128 bits, and the low 128 bits of the result
   * `0`: `add_qint_22()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The sum.
   */
  add22(other) {
    const a = /** @type {Qint} */ (this);
    const b = other;

    if (a.#rh === 0n) {
      return b;
    } else if (b.#rh === 0n) {
      return a;
    }

    switch (Qint.#compareAbs22(a, b)) {
      case 0: {
        if (a.#sgn !== b.#sgn) {
          return Qint.ZERO;
        }

        return new Qint(a.#rh, a.#rl, a.#ex + 1, a.#sgn);
      }

      case -1: {
        return b.add22(a);
      }
    }

    // From here on, `|a| > |b|`, so `a.#ex >= b.#ex`.

    const M128 = Qint.#M128;
    const k    = a.#ex - b.#ex;
    let   ah   = a.#rh;
    let   bh   = b.#rh;

    if (k > 0) {
      bh = (k >= 128) ? 0n : (bh >> BigInt(k));
    }

    // Now `ah + bh`, with error at most 1 unit in the last place, for the
    // part of `bh` shifted out.

    let ex = a.#ex;
    let ch;

    if (a.#sgn !== b.#sgn) {
      // The signs differ: `C = A + (-B)`.
      ch = (ah - bh) & M128;

      // `ch` is not 0, since `|a| > |b|`.
      let shift = Qint.#leadingZeros128(ch);

      if (shift > 0) {
        // Shifts `A` and `B` left by `shift` bits, which for `B` is a shift
        // right by `k` and then left by `shift`; `k` is less than 128 here,
        // since otherwise `bh` would be 0 and `shift` 0.
        ah = (ah << BigInt(shift)) & M128;
        bh = (shift >= k)
          ? ((b.#rh << BigInt(shift - k)) & M128)
          : (b.#rh >> BigInt(k - shift));
        ex -= shift;
        ch = (ah - bh) & M128;

        // `ch` is not 0, since `|a| > |b|`.
        shift = Qint.#leadingZeros128(ch);
      }

      // If `shift` is 1, the error is doubled, so less than 2 units in the
      // last place.
      ch = (ch << BigInt(shift)) & M128;
      ex -= shift;
    } else {
      ch = ah + bh;

      if ((ch >> 128n) !== 0n) {
        ch = (1n << 127n) | ((ch & M128) >> 1n);
        ex++;
      }
    }

    return new Qint(ch, 0n, ex, a.#sgn);
  }

  /**
   * The product of this value and another, with error less than 14 units in
   * the last place of the 256 bits: `mul_qint()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul(other) {
    const [ahh, ahl, alh, all] = this.#limbs();
    const [bhh, bhl, blh, bll] = other.#limbs();

    const r33 = ahh * bhh;

    const r32 = ahh * bhl;
    const r23 = ahl * bhh;

    const r31 = ahh * blh;
    const r13 = alh * bhh;
    const r22 = ahl * bhl;

    const r30 = ahh * bll;
    const r03 = all * bhh;
    const r21 = ahl * blh;
    const r12 = alh * bhl;

    // The sum of the terms of "degree" 3, divided by `2 ** 64`, which is
    // less than `2 ** 66`.
    const t3 = (r12 >> 64n) + (r21 >> 64n) + (r03 >> 64n) + (r30 >> 64n);

    // The sum of the terms of "degree" 3 and 4, and of 3 to 5, each with
    // its carries.
    const t4 = r22 + t3 + r13 + r31;
    const t5 = r23 + ((t4 & Qint.#M128) >> 64n) + r32;

    return Qint.#productOf(r33, t5, t4, t5 >> 128n, t4 >> 128n, this, other);
  }

  /**
   * The product of this value and another, considering only the high 64
   * bits of the other, with error less than 2 units in the last place of the
   * 256 bits: `mul_qint_41()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul41(other) {
    const [ahh, ahl, alh, all] = this.#limbs();
    const bhh                  = other.hh;

    const r33 = ahh * bhh;
    const r23 = ahl * bhh;
    const r13 = alh * bhh;
    const r03 = all * bhh;

    const t4 = r13 + (r03 >> 64n);
    const t5 = r23 + ((t4 & Qint.#M128) >> 64n);

    return Qint.#productOf(r33, t5, t4, t5 >> 128n, t4 >> 128n, this, other);
  }

  /**
   * The product of this value and another, considering only the high 192
   * bits of each, with error less than 6 units in the last place of the 256
   * bits: `mul_qint_33()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul33(other) {
    const [ahh, ahl, alh] = this.#limbs();
    const [bhh, bhl, blh] = other.#limbs();

    const r33 = ahh * bhh;

    const r32 = ahh * bhl;
    const r23 = ahl * bhh;

    const r31 = ahh * blh;
    const r13 = alh * bhh;
    const r22 = ahl * bhl;

    const r21 = ahl * blh;
    const r12 = alh * bhl;

    const t3 = (r12 >> 64n) + (r21 >> 64n);
    const t4 = r22 + t3 + r13 + r31;
    const t5 = r23 + ((t4 & Qint.#M128) >> 64n) + r32;

    return Qint.#productOf(r33, t5, t4, t5 >> 128n, t4 >> 128n, this, other);
  }

  /**
   * The product of this value and another, considering only the high 192
   * bits of this one and the high 64 bits of the other, exactly:
   * `mul_qint_31()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul31(other) {
    const [ahh, ahl, alh] = this.#limbs();
    const bhh             = other.hh;

    const r33 = ahh * bhh;
    const r23 = ahl * bhh;
    const r13 = alh * bhh;

    const t4 = r13;
    const t5 = r23 + (t4 >> 64n);

    return Qint.#productOf(r33, t5, t4, t5 >> 128n, 0n, this, other);
  }

  /**
   * The product of this value and another, considering only the high 128
   * bits of each, exactly: `mul_qint_22()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul22(other) {
    const [ahh, ahl] = this.#limbs();
    const [bhh, bhl] = other.#limbs();

    const r33 = ahh * bhh;

    const r32 = ahh * bhl;
    const r23 = ahl * bhh;

    const r22 = ahl * bhl;

    const t4 = r22;
    const t5 = r23 + (t4 >> 64n) + r32;

    return Qint.#productOf(r33, t5, t4, t5 >> 128n, 0n, this, other);
  }

  /**
   * The product of this value and another, considering only the high 128
   * bits of this one and the high 64 bits of the other, exactly:
   * `mul_qint_21()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul21(other) {
    const [ahh, ahl] = this.#limbs();
    const bhh        = other.hh;

    const r33 = ahh * bhh;
    const r23 = ahl * bhh;

    const t6 = r33 + (r23 >> 64n);
    const t5 = (r23 << 64n) & Qint.#M128;

    return Qint.#normalizedProduct(t6, t5, this, other);
  }

  /**
   * The product of this value and another, considering only the high 64
   * bits of each, exactly: `mul_qint_11()`.
   *
   * @param {Qint} other The other value.
   * @returns {Qint} The product.
   */
  mul11(other) {
    const t6 = this.hh * other.hh;
    const ex = ((t6 >> 127n) === 0n) ? 1 : 0;

    return new Qint(
      t6 << BigInt(ex), 0n, this.#ex + other.#ex + 1 - ex,
      this.#sgn ^ other.#sgn);
  }

  /**
   * The product of this value and an integer, with error less than 2 units
   * in the last place of the 256 bits: `mul_qint_2()`.
   *
   * @param {number} b The integer, of magnitude less than `2 ** 53`.
   * @returns {Qint} The product.
   */
  mulInt(b) {
    if (b === 0) {
      return Qint.ZERO;
    }

    const sgn = ((b < 0) ? 1 : 0) ^ this.#sgn;
    let   c   = BigInt(Math.abs(b));

    if (c === 1n) {
      return new Qint(this.#rh, this.#rl, this.#ex, sgn);
    }

    const M128 = Qint.#M128;
    let   ex   = this.#ex + 64;

    // Scales `c` so that `2 ** 63 <= c < 2 ** 64`.
    const k = FloatBits.leadingZeros64(c);

    c <<= BigInt(k);
    ex -= k;

    const [hh, hl, lh, ll] = this.#limbs();

    let t3 = hh * c;
    let t2 = hl * c;
    let t1 = lh * c;
    const t0 = ll * c;

    // The term of degree 0, divided by `2 ** 64`; the sum of the terms of
    // degree 0 and 1; and of 0 to 2, each with its carry.
    let t = t0 >> 64n;

    t1 += t;

    let carry = t1 >> 128n;

    t1 &= M128;
    t = (carry << 64n) | (t1 >> 64n);
    t2 += t;
    carry = t2 >> 128n;
    t2 &= M128;

    t3 = (t3 + ((carry << 64n) | (t2 >> 64n))) & M128;

    // `shift` is 0 or 1, since this value's high limb and `c` are each at
    // least `2 ** 63`.
    const shift = FloatBits.leadingZeros64(t3 >> 64n);

    t2 = ((t2 << 64n) | (t1 & Qint.#M64)) & M128;

    // Only the low part of `t0` is left out, which is less than 1 unit in the
    // last place.
    if (shift !== 0) {
      // The error is doubled, so less than 2 units in the last place.
      return new Qint(
        ((t3 << 1n) | (t2 >> 127n)) & M128, (t2 << 1n) & M128, ex - 1, sgn);
    }

    return new Qint(t3, t2, ex, sgn);
  }

  /**
   * This value as an integer, rounded toward zero: `qint_toi()`.
   *
   * @returns {number} The integer, of magnitude less than `2 ** 53`.
   */
  toInteger() {
    if (this.#ex < 0) {
      return 0;
    }

    const r = Number(this.hh >> BigInt(63 - this.#ex));

    return (this.#sgn !== 0) ? -r : r;
  }

  /**
   * This value rounded to the nearest `number`, ties to even: `qint_tod()`,
   * rounding to nearest, for a value whose exponent is at least `-1075`.
   *
   * @returns {number} The rounded value.
   */
  toNumber() {
    if (this.#ex === -1075) {
      // Every bit is shifted out: `|a| < 2 ** -1074`, which rounds to `0.0`
      // or to `2 ** -1074`.
      const hh     = this.hh;
      const rb     = hh >> 63n;
      const sb     = (((hh << 1n) & Qint.#M64) !== 0n) || (this.hl !== 0n)
        || (this.#rl !== 0n);
      const result = ((rb === 0n) || !sb) ? 0.0 : FloatBits.pow2(-1074);

      return (this.#sgn !== 0) ? -result : result;
    }

    const a  = this.#subnormalized();
    const hh = a.hh;

    // `r` is the significand, in `[1, 2)`, and `rd` the part of a unit in
    // the last place which the rest of the significand rounds it by: a half
    // unit for the round bit, and a quarter more for the sticky bits.
    let r  = FloatBits.fromBits((hh >> 11n) | (0x3ffn << 52n));
    let rd = 0.0;

    if ((hh & 0x400n) !== 0n) {
      rd += Qint.#HALF_ULP;
    }

    if (((hh & 0x3ffn) !== 0n) || (a.hl !== 0n) || (a.#rl !== 0n)) {
      rd += Qint.#QUARTER_ULP;
    }

    if (a.#sgn !== 0) {
      r  = -r;
      rd = -rd;
    }

    r += rd;

    let e;

    if (a.#ex > -1023) {
      // A normal `number`.
      if (a.#ex > 1023) {
        if (a.#ex === 1024) {
          r *= 2.0;
          e = FloatBits.pow2(1023);
        } else {
          r = Number.MAX_VALUE;
          e = Number.MAX_VALUE;
        }
      } else {
        e = FloatBits.pow2(a.#ex);
      }
    } else if (a.#ex < -1074) {
      // Below the subnormal range, as CORE-MATH guards it.
      if (a.#ex === -1075) {
        r *= 0.5;
        e = FloatBits.pow2(-1074);
      } else {
        r = FloatBits.pow2(-1074);
        e = FloatBits.pow2(-1074);
      }
    } else {
      // A subnormal `number`, whose significand was rounded to its precision
      // by `#subnormalized()`, so that this product is exact.
      e = FloatBits.pow2(a.#ex);
    }

    return r * e;
  }

  /**
   * Gives the four 64-bit limbs of the significand.
   *
   * @returns {[bigint, bigint, bigint, bigint]} The limbs `hh`, `hl`, `lh`,
   *   and `ll`.
   */
  #limbs() {
    const M64 = Qint.#M64;
    const rh  = this.#rh;
    const rl  = this.#rl;

    return [rh >> 64n, rh & M64, rl >> 64n, rl & M64];
  }

  /**
   * This value with its significand rounded to the precision of a subnormal
   * `number`, to nearest, if it is in the subnormal range:
   * `subnormalize_qint()`, rounding to nearest, for a value whose exponent is
   * more than `-1075`.
   *
   * @returns {Qint} The value, rounded.
   */
  #subnormalized() {
    if (this.#ex > -1023) {
      return this;
    }

    // From 12 to 63.
    const ex = -(1011 + this.#ex);
    const hh = this.hh;
    const md = (hh >> BigInt(ex - 1)) & 1n;

    // As in CORE-MATH, the sticky bit takes the low `64 - ex` bits of `hh`.
    const lo = ((hh & (Qint.#M64 >> BigInt(ex))) !== 0n)
      || (this.hl !== 0n) || (this.#rl !== 0n);
    let   hi = hh >> BigInt(ex);

    hi += lo ? md : (hi & md);

    const rounded = (hi << BigInt(ex)) & Qint.#M64;

    return (rounded === 0n)
      ? new Qint(1n << 127n, 0n, this.#ex + 1, this.#sgn)
      : new Qint(rounded << 64n, 0n, this.#ex, this.#sgn);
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

  /** @type {Qint} Minus one, exactly: `M_ONE_Q`. */
  static M_ONE = new Qint(1n << 127n, 0n, 0, 1);

  /**
   * @type {Qint} An approximation of `log(2)`, with absolute error less than
   * `2 ** -256.14`: `LOG2_Q`.
   */
  static LOG2 = new Qint(
    0xb172_17f7_d1cf_79ab_c9e3_b398_03f2_f6afn,
    0x40f3_4326_7298_b62d_8a0d_175b_8baa_fa2bn, -1, 0);

  /**
   * @type {Qint} An approximation of `2 ** 12 / log(2)`, with absolute error
   * less than `2 ** -52.96`: `LOG2_INV_Q`.
   */
  static LOG2_INV = new Qint(0xb8aa_3b29_5c17_f0bcn << 64n, 0n, 12, 0);

  /** @type {Qint} Zero, exactly: `ZERO_Q`. */
  static ZERO = new Qint(0n, 0n, 0, 0);

  /**
   * @type {ReadonlyArray<Qint>} The approximations of the inverse of `x` for
   * `i / 2 ** 7 <= x < (i + 1) / 2 ** 7`, for `90 <= i <= 181`, at index
   * `i - 90`: of 9 bits each, and exactly `1` for `i` 127 and 128
   * (`_INVERSE_3_1`). There is no rounding error here; the only approximation
   * error is in {@link #LOG_INV_3_1}.
   */
  static INVERSE_3_1 = Object.freeze([
    Qint.fromLimbs(0xb500000000000000n, 0x0n, // i=90
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xb300000000000000n, 0x0n, // i=91
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xb100000000000000n, 0x0n, // i=92
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xaf00000000000000n, 0x0n, // i=93
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xad80000000000000n, 0x0n, // i=94
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xab80000000000000n, 0x0n, // i=95
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xaa00000000000000n, 0x0n, // i=96
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xa800000000000000n, 0x0n, // i=97
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xa680000000000000n, 0x0n, // i=98
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xa480000000000000n, 0x0n, // i=99
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xa300000000000000n, 0x0n, // i=100
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xa180000000000000n, 0x0n, // i=101
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xa000000000000000n, 0x0n, // i=102
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9e80000000000000n, 0x0n, // i=103
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9d00000000000000n, 0x0n, // i=104
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9b80000000000000n, 0x0n, // i=105
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9a00000000000000n, 0x0n, // i=106
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9880000000000000n, 0x0n, // i=107
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9700000000000000n, 0x0n, // i=108
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9580000000000000n, 0x0n, // i=109
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9480000000000000n, 0x0n, // i=110
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9300000000000000n, 0x0n, // i=111
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9180000000000000n, 0x0n, // i=112
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x9080000000000000n, 0x0n, // i=113
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8f00000000000000n, 0x0n, // i=114
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8e00000000000000n, 0x0n, // i=115
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8c80000000000000n, 0x0n, // i=116
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8b80000000000000n, 0x0n, // i=117
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8a80000000000000n, 0x0n, // i=118
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8900000000000000n, 0x0n, // i=119
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8800000000000000n, 0x0n, // i=120
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8700000000000000n, 0x0n, // i=121
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8580000000000000n, 0x0n, // i=122
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8480000000000000n, 0x0n, // i=123
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8380000000000000n, 0x0n, // i=124
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8280000000000000n, 0x0n, // i=125
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8180000000000000n, 0x0n, // i=126
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // i=127
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // i=128
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xfd00000000000000n, 0x0n, // i=129
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfb00000000000000n, 0x0n, // i=130
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xf900000000000000n, 0x0n, // i=131
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xf780000000000000n, 0x0n, // i=132
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xf580000000000000n, 0x0n, // i=133
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xf380000000000000n, 0x0n, // i=134
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xf200000000000000n, 0x0n, // i=135
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xf000000000000000n, 0x0n, // i=136
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xee80000000000000n, 0x0n, // i=137
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xec80000000000000n, 0x0n, // i=138
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xeb00000000000000n, 0x0n, // i=139
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xe900000000000000n, 0x0n, // i=140
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xe780000000000000n, 0x0n, // i=141
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xe600000000000000n, 0x0n, // i=142
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xe480000000000000n, 0x0n, // i=143
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xe300000000000000n, 0x0n, // i=144
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xe100000000000000n, 0x0n, // i=145
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xdf80000000000000n, 0x0n, // i=146
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xde00000000000000n, 0x0n, // i=147
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xdc80000000000000n, 0x0n, // i=148
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xdb00000000000000n, 0x0n, // i=149
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd980000000000000n, 0x0n, // i=150
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd880000000000000n, 0x0n, // i=151
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd700000000000000n, 0x0n, // i=152
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd580000000000000n, 0x0n, // i=153
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd400000000000000n, 0x0n, // i=154
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd280000000000000n, 0x0n, // i=155
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd180000000000000n, 0x0n, // i=156
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xd000000000000000n, 0x0n, // i=157
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xce80000000000000n, 0x0n, // i=158
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xcd80000000000000n, 0x0n, // i=159
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xcc00000000000000n, 0x0n, // i=160
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xcb00000000000000n, 0x0n, // i=161
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc980000000000000n, 0x0n, // i=162
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc880000000000000n, 0x0n, // i=163
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc700000000000000n, 0x0n, // i=164
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc600000000000000n, 0x0n, // i=165
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc500000000000000n, 0x0n, // i=166
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc380000000000000n, 0x0n, // i=167
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc280000000000000n, 0x0n, // i=168
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc180000000000000n, 0x0n, // i=169
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xc000000000000000n, 0x0n, // i=170
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xbf00000000000000n, 0x0n, // i=171
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xbe00000000000000n, 0x0n, // i=172
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xbd00000000000000n, 0x0n, // i=173
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xbc00000000000000n, 0x0n, // i=174
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xba80000000000000n, 0x0n, // i=175
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xb980000000000000n, 0x0n, // i=176
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xb880000000000000n, 0x0n, // i=177
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xb780000000000000n, 0x0n, // i=178
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xb680000000000000n, 0x0n, // i=179
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xb580000000000000n, 0x0n, // i=180
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xb480000000000000n, 0x0n, // i=181
      0x0n, 0x0n, -1, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The approximations of the inverse of
   * `j / 2 ** 13`, for `8128 <= j <= 8256`, at index `j - 8128`: of 14 bits
   * each, and exactly `1` for `j` 8191 and 8192 (`_INVERSE_3_2`). There is no
   * rounding error here; the only approximation error is in
   * {@link #LOG_INV_3_2}.
   */
  static INVERSE_3_2 = Object.freeze([
    Qint.fromLimbs(0x8100000000000000n, 0x0n, // j=8128
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80fc000000000000n, 0x0n, // j=8129
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80f8000000000000n, 0x0n, // j=8130
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80f4000000000000n, 0x0n, // j=8131
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80f0000000000000n, 0x0n, // j=8132
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80ec000000000000n, 0x0n, // j=8133
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80e8000000000000n, 0x0n, // j=8134
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80e4000000000000n, 0x0n, // j=8135
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80e0000000000000n, 0x0n, // j=8136
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80dc000000000000n, 0x0n, // j=8137
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80d8000000000000n, 0x0n, // j=8138
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80d4000000000000n, 0x0n, // j=8139
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80d0000000000000n, 0x0n, // j=8140
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80cc000000000000n, 0x0n, // j=8141
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80c8000000000000n, 0x0n, // j=8142
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80c4000000000000n, 0x0n, // j=8143
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80c0000000000000n, 0x0n, // j=8144
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80bc000000000000n, 0x0n, // j=8145
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80b8000000000000n, 0x0n, // j=8146
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80b4000000000000n, 0x0n, // j=8147
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80b0000000000000n, 0x0n, // j=8148
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80ac000000000000n, 0x0n, // j=8149
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80a8000000000000n, 0x0n, // j=8150
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80a4000000000000n, 0x0n, // j=8151
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80a0000000000000n, 0x0n, // j=8152
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x809c000000000000n, 0x0n, // j=8153
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8098000000000000n, 0x0n, // j=8154
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8094000000000000n, 0x0n, // j=8155
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8090000000000000n, 0x0n, // j=8156
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x808c000000000000n, 0x0n, // j=8157
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8088000000000000n, 0x0n, // j=8158
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8084000000000000n, 0x0n, // j=8159
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8080000000000000n, 0x0n, // j=8160
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x807c000000000000n, 0x0n, // j=8161
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8078000000000000n, 0x0n, // j=8162
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8074000000000000n, 0x0n, // j=8163
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8070000000000000n, 0x0n, // j=8164
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x806c000000000000n, 0x0n, // j=8165
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8068000000000000n, 0x0n, // j=8166
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8064000000000000n, 0x0n, // j=8167
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8060000000000000n, 0x0n, // j=8168
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x805c000000000000n, 0x0n, // j=8169
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8058000000000000n, 0x0n, // j=8170
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8054000000000000n, 0x0n, // j=8171
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8050000000000000n, 0x0n, // j=8172
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x804c000000000000n, 0x0n, // j=8173
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8048000000000000n, 0x0n, // j=8174
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8044000000000000n, 0x0n, // j=8175
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8040000000000000n, 0x0n, // j=8176
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x803c000000000000n, 0x0n, // j=8177
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8038000000000000n, 0x0n, // j=8178
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8034000000000000n, 0x0n, // j=8179
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8030000000000000n, 0x0n, // j=8180
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x802c000000000000n, 0x0n, // j=8181
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8028000000000000n, 0x0n, // j=8182
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8024000000000000n, 0x0n, // j=8183
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8020000000000000n, 0x0n, // j=8184
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x801c000000000000n, 0x0n, // j=8185
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8018000000000000n, 0x0n, // j=8186
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8014000000000000n, 0x0n, // j=8187
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8010000000000000n, 0x0n, // j=8188
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x800c000000000000n, 0x0n, // j=8189
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8008000000000000n, 0x0n, // j=8190
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // j=8191
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // j=8192
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0xfff4000000000000n, 0x0n, // j=8193
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffec000000000000n, 0x0n, // j=8194
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffe4000000000000n, 0x0n, // j=8195
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffdc000000000000n, 0x0n, // j=8196
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffd4000000000000n, 0x0n, // j=8197
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffcc000000000000n, 0x0n, // j=8198
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffc4000000000000n, 0x0n, // j=8199
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffbc000000000000n, 0x0n, // j=8200
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffb4000000000000n, 0x0n, // j=8201
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffac000000000000n, 0x0n, // j=8202
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xffa4000000000000n, 0x0n, // j=8203
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff9c000000000000n, 0x0n, // j=8204
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff94000000000000n, 0x0n, // j=8205
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff8c000000000000n, 0x0n, // j=8206
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff84000000000000n, 0x0n, // j=8207
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff7c000000000000n, 0x0n, // j=8208
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff74000000000000n, 0x0n, // j=8209
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff6c000000000000n, 0x0n, // j=8210
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff64000000000000n, 0x0n, // j=8211
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff5c000000000000n, 0x0n, // j=8212
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff54000000000000n, 0x0n, // j=8213
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff4c000000000000n, 0x0n, // j=8214
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff44000000000000n, 0x0n, // j=8215
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff3c000000000000n, 0x0n, // j=8216
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff34000000000000n, 0x0n, // j=8217
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff2c000000000000n, 0x0n, // j=8218
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff24000000000000n, 0x0n, // j=8219
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff1c000000000000n, 0x0n, // j=8220
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff14000000000000n, 0x0n, // j=8221
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff0c000000000000n, 0x0n, // j=8222
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xff04000000000000n, 0x0n, // j=8223
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfefc000000000000n, 0x0n, // j=8224
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfef4000000000000n, 0x0n, // j=8225
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfeec000000000000n, 0x0n, // j=8226
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfee4000000000000n, 0x0n, // j=8227
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfedc000000000000n, 0x0n, // j=8228
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfed4000000000000n, 0x0n, // j=8229
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfecc000000000000n, 0x0n, // j=8230
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfec4000000000000n, 0x0n, // j=8231
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfebc000000000000n, 0x0n, // j=8232
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfeb4000000000000n, 0x0n, // j=8233
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfeac000000000000n, 0x0n, // j=8234
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfea4000000000000n, 0x0n, // j=8235
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe9c000000000000n, 0x0n, // j=8236
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe98000000000000n, 0x0n, // j=8237
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe90000000000000n, 0x0n, // j=8238
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe88000000000000n, 0x0n, // j=8239
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe80000000000000n, 0x0n, // j=8240
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe78000000000000n, 0x0n, // j=8241
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe70000000000000n, 0x0n, // j=8242
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe68000000000000n, 0x0n, // j=8243
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe60000000000000n, 0x0n, // j=8244
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe58000000000000n, 0x0n, // j=8245
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe50000000000000n, 0x0n, // j=8246
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe48000000000000n, 0x0n, // j=8247
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe40000000000000n, 0x0n, // j=8248
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe38000000000000n, 0x0n, // j=8249
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe30000000000000n, 0x0n, // j=8250
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe28000000000000n, 0x0n, // j=8251
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe20000000000000n, 0x0n, // j=8252
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe18000000000000n, 0x0n, // j=8253
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe10000000000000n, 0x0n, // j=8254
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe08000000000000n, 0x0n, // j=8255
      0x0n, 0x0n, -1, 0),
    Qint.fromLimbs(0xfe00000000000000n, 0x0n, // j=8256
      0x0n, 0x0n, -1, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The approximations of
   * `-log(INVERSE_3_1[i - 90])`, for `90 <= i <= 181`, at index `i - 90`, with
   * error at most `2 ** -258` (absolute) and `2 ** -256` (relative)
   * (`_LOG_INV_3_1`).
   */
  static LOG_INV_3_1 = Object.freeze([
    Qint.fromLimbs(0xb1641795ce3ca97bn, 0x7af915300e517391n, // i=90
      0x362aee92bfa25a80n, 0x1646679ea2568305n, -2, 1),
    Qint.fromLimbs(0xabb3b8ba2ad362a4n, 0xd5b6506cc17a01f1n, // i=91
      0x706866327ef7c050n, 0x628f2d55f109eac9n, -2, 1),
    Qint.fromLimbs(0xa5f2fcabbbc506dan, 0x64ca4fb7ec323d72n, // i=92
      0xa68b0ce7a5e0a7ean, 0xd6cad0f0b6c847efn, -2, 1),
    Qint.fromLimbs(0xa0218434353f1de8n, 0x6093efa632530ac8n, // i=93
      0x304fb3b2345b41a9n, 0xe440d92b32eac488n, -2, 1),
    Qint.fromLimbs(0x9bb93315fec2d792n, 0xa7589fba0865790dn, // i=94
      0x82b75e91fcdfa14en, 0x98d12c3138e33333n, -2, 1),
    Qint.fromLimbs(0x95c981d5c4e924edn, 0x29404f5aa577d6b1n, // i=95
      0xba0ea3f2ae1e1d07n, 0x758e4ab7f718ea9fn, -2, 1),
    Qint.fromLimbs(0x914a0fde7bcb2d12n, 0x1429ed3aea197a5dn, // i=96
      0x355a6f4f0ec5ce8fn, 0xc4eca5fff76cbf20n, -2, 1),
    Qint.fromLimbs(0x8b3ae55d5d30701cn, 0xe63eab883717047en, // i=97
      0xcfa09487833ea69n, 0x8791b8732b281e2fn, -2, 1),
    Qint.fromLimbs(0x86a35abcd5ba5903n, 0xec81c3cbd925cccfn, // i=98
      0x6a2f869f2c41ea0an, 0x261913d1bbc49fafn, -2, 1),
    Qint.fromLimbs(0x8073622d6a80e634n, 0x6a97009015316070n, // i=99
      0x9f1d0d49f7cf8122n, 0xc0baf08f2dd617cfn, -2, 1),
    Qint.fromLimbs(0xf7856e5ee2c9b290n, 0xc6f2a1b84190a7d6n, // i=100
      0x94261a0e91f0e8f2n, 0x960d286867d7da8dn, -3, 1),
    Qint.fromLimbs(0xee0de5055f63eb06n, 0x98a33316df83ba56n, // i=101
      0xa28f0225cea42f20n, 0xc8c87785c07b059dn, -3, 1),
    Qint.fromLimbs(0xe47fbe3cd4d10d61n, 0x2ec0f797fdcd1257n, // i=102
      0x1d97a9d046b706c5n, 0xc3c4cfd592ff1d1bn, -3, 1),
    Qint.fromLimbs(0xdada8cf47dad2374n, 0x4ffb833c3409ee78n, // i=103
      0x3713df786be7d79fn, 0xdfdccbdb9cc5e4fcn, -3, 1),
    Qint.fromLimbs(0xd11de0ff15ab18c9n, 0xb88d83d4cc613f1fn, // i=104
      0x8db36c5996f30e02n, 0x67caaac70b1e203fn, -3, 1),
    Qint.fromLimbs(0xc74946f4436a0552n, 0xc4f5cb531201c0d0n, // i=105
      0xe377c62941756ddan, 0xbf31ff26e7952aa7n, -3, 1),
    Qint.fromLimbs(0xbd5c481086c848dfn, 0x1b596b503040323fn, // i=106
      0xf0a4a6c408595abbn, 0x18b2e81de5a7413dn, -3, 1),
    Qint.fromLimbs(0xb3566a13956a86f6n, 0xff1b1e1574d9fd53n, // i=107
      0xd790e4993973cb21n, 0xb570c1978023c83n, -3, 1),
    Qint.fromLimbs(0xa9372f1d0da1bd17n, 0x200eb71e58cd36den, // i=108
      0x631daa222aa1cc5en, 0xc53df36a99bd161en, -3, 1),
    Qint.fromLimbs(0x9efe158766314e54n, 0xc571827efe892fc4n, // i=109
      0x5fb87ab4717a500n, 0x73890974d65b5cfdn, -3, 1),
    Qint.fromLimbs(0x981eb8c723fe97f4n, 0xa31c134fb702d431n, // i=110
      0xa1267633d7a950a6n, 0xf1d435478be2e98dn, -3, 1),
    Qint.fromLimbs(0x8db956a97b3d0148n, 0x3023472cd739f9den, // i=111
      0x3f642654cbb04a9bn, 0x501b839196278b37n, -3, 1),
    Qint.fromLimbs(0x8338a89652cb7150n, 0xc647eb86498c2ce1n, // i=112
      0x6fdaaacd24ed99fcn, 0x73619b3ac0a2580en, -3, 1),
    Qint.fromLimbs(0xf85186008b15330bn, 0xe64b8b775997898dn, // i=113
      0x3474d3375b525967n, 0x1851f0a96f698496n, -4, 1),
    Qint.fromLimbs(0xe2f2a47ade3a18aen, 0xb0bf7c0b0d8bb4ecn, // i=114
      0xb357c6e1bb965608n, 0xb1f3fb65de3326acn, -4, 1),
    Qint.fromLimbs(0xd49369d256ab1b28n, 0x5e9154e1d5263cd4n, // i=115
      0xfb3f11769cc680efn, 0x5588fd21488d3117n, -4, 1),
    Qint.fromLimbs(0xbed3b36bd8966422n, 0x240644d7d9ed08aen, // i=116
      0x8bd331e0f0163a57n, 0xad0c8b665d0ba662n, -4, 1),
    Qint.fromLimbs(0xb032c549ba861d8en, 0xf74e27bc92ce336an, // i=117
      0x476c441f8cbfb247n, 0xb421b4cceddb6decn, -4, 1),
    Qint.fromLimbs(0xa176e5f5323781ddn, 0xd4f935996c92e8cbn, // i=118
      0xb1ed0cd9e5eb16c4n, 0xd070037b7a65dbb6n, -4, 1),
    Qint.fromLimbs(0x8b29b7751bd70743n, 0x12e0b9ee992f236dn, // i=119
      0x21482d3342d35569n, 0xbf365c4132567724n, -4, 1),
    Qint.fromLimbs(0xf85186008b15330bn, 0xe64b8b775997898dn, // i=120
      0x3474d3375b525967n, 0x1851f0a96f698496n, -5, 1),
    Qint.fromLimbs(0xda16eb88cb8df614n, 0x68a63ecfb66e94abn, // i=121
      0xce26340fc53dc9e7n, 0x7778bea9e4485112n, -5, 1),
    Qint.fromLimbs(0xac52dd7e4726a463n, 0x547a963a91bb3012n, // i=122
      0x6146c24c8704d774n, 0x9181c8e24fdd9bf3n, -5, 1),
    Qint.fromLimbs(0x8d86cc491ecbfe16n, 0x51776453b7e8254dn, // i=123
      0x1fe3399d400c4228n, 0x939ae69b03a586bcn, -5, 1),
    Qint.fromLimbs(0xdcfe013d7c8cbfden, 0xa32dbac46f30cffen, // i=124
      0xda998fa29b9bb98bn, 0x121d35ae45b4e2e1n, -6, 1),
    Qint.fromLimbs(0x9e75221a352ba779n, 0xa52b7ea62f2198d0n, // i=125
      0x797189a4ceffb772n, 0x67b1205aea8ed5f1n, -6, 1),
    Qint.fromLimbs(0xbee23afc0853b6e9n, 0x289782c20df350a1n, // i=126
      0x4943001d3f0647d1n, 0x907db46b91a9be11n, -7, 1),
    Qint.fromLimbs(0x0n, 0x0n, // i=127
      0x0n, 0x0n, 255, 1),
    Qint.fromLimbs(0x0n, 0x0n, // i=128
      0x0n, 0x0n, 255, 1),
    Qint.fromLimbs(0xc122451c45155104n, 0xb16137f09a002b3cn, // i=129
      0x114425f06f494d45n, 0xe2fa6c6fbca3a43an, -7, 0),
    Qint.fromLimbs(0xa195492cc06604e6n, 0x4a18dff7cdb4ae5cn, // i=130
      0x1b120e15ca3dceb7n, 0x62148cc46c40db43n, -6, 0),
    Qint.fromLimbs(0xe31e9760a5578c63n, 0xf9eb2f284f31c35cn, // i=131
      0x739276a47bc0067fn, 0x13d3be097b445a02n, -6, 0),
    Qint.fromLimbs(0x8a4f1f2002d46756n, 0x5be970314148c644n, // i=132
      0xd7177b23dafc1e78n, 0x62496477de5b9b70n, -5, 0),
    Qint.fromLimbs(0xab8ae2601e777722n, 0x3b89d7f254f8d4dn, // i=133
      0x7fea49aded4406bdn, 0xbd68cbc383b2b959n, -5, 0),
    Qint.fromLimbs(0xcd0c3dab9ef3dd1bn, 0x13b26f298aa357c8n, // i=134
      0x307b8ee396d79ef6n, 0x801ddc72263552e3n, -5, 0),
    Qint.fromLimbs(0xe65b9e6eed965c36n, 0xe09f5fe2058d6005n, // i=135
      0xb58f9a65c1043b41n, 0xe2faca238c300fa9n, -5, 0),
    Qint.fromLimbs(0x842cc5acf1d03445n, 0x1fecdfa819b96097n, // i=136
      0xe362c7f8dd18e5cbn, 0x2c885ebb0a67bc24n, -4, 0),
    Qint.fromLimbs(0x9103dae3c2a4ec67n, 0xe0863df62ab56719n, // i=137
      0xe0c7d4d12db021b8n, 0x55776e4da79f922an, -4, 0),
    Qint.fromLimbs(0xa242f01edefd6a37n, 0x469355b78dc796e2n, // i=138
      0xb3c575a2031956ecn, 0x395fd54d8695b022n, -4, 0),
    Qint.fromLimbs(0xaf4ad26cbc8e5be7n, 0xe8b8b88a14ff0cdn, // i=139
      0x9ad6b7f2deaa8ae6n, 0x47e37e4affafd5a1n, -4, 0),
    Qint.fromLimbs(0xc0cbf17a071f80dcn, 0xf96ffdf76a147cccn, // i=140
      0x3700761ca4fb5278n, 0xf6961709acabf991n, -4, 0),
    Qint.fromLimbs(0xce06196a692a41fbn, 0xbe3ccc15326765fn, // i=141
      0x733187c6d6f39bb8n, 0xe3f54edc6e2e0350n, -4, 0),
    Qint.fromLimbs(0xdb56446d6ad8deffn, 0xa8112e35a60e6374n, // i=142
      0xdd62571dda9ce602n, 0xe44b58c81d361f18n, -4, 0),
    Qint.fromLimbs(0xe8bcbc410c9b219dn, 0xaf7df76ad29e5b5fn, // i=143
      0xe6a09f8913389334n, 0x7de7a2535752b786n, -4, 0),
    Qint.fromLimbs(0xf639cc185088fe5dn, 0x4066e87f2c0f733fn, // i=144
      0x8296a39b87519924n, 0x5a18333a98b0adbcn, -4, 0),
    Qint.fromLimbs(0x842cc5acf1d03445n, 0x1fecdfa819b96097n, // i=145
      0xe362c7f8dd18e5cbn, 0x2c885ebb0a67bc24n, -3, 0),
    Qint.fromLimbs(0x8b064012593d85a5n, 0x52013c7a80ad089bn, // i=146
      0x42ada32f6b02af2dn, 0x88cfab3b8ffc09bcn, -3, 0),
    Qint.fromLimbs(0x91eb89524e100d23n, 0x8fd3df5c52d67e7bn, // i=147
      0x2024f18ebc9b8af6n, 0x81f936979eefae26n, -3, 0),
    Qint.fromLimbs(0x98dcca69d27c263bn, 0x8e94203f336fc8c4n, // i=148
      0xcfe4e777e9932f10n, 0x9ed7ba1820b6ff5n, -3, 0),
    Qint.fromLimbs(0x9fda2d2cc9465c4fn, 0x32b9565f5355181n, // i=149
      0xdc751798a72b3dc9n, 0x56eca518e7d2fe44n, -3, 0),
    Qint.fromLimbs(0xa6e3dc4bde0e3cdbn, 0x570ff874170d2a8n, // i=150
      0xc7be23c834886156n, 0xbd706a5a2627f5aan, -3, 0),
    Qint.fromLimbs(0xab9be6480c66ea9en, 0x9ae21fd871b8d27cn, // i=151
      0x7851f4e516e5c9bfn, 0xc1c5a79f56e96b76n, -3, 0),
    Qint.fromLimbs(0xb2ba75f46099cf8bn, 0x2c3c2e77904afa78n, // i=152
      0x77fa400e7e689a3n, 0x30a5f043d61bad59n, -3, 0),
    Qint.fromLimbs(0xb9e5c83a7e8a655bn, 0xcbffe9661fe72421n, // i=153
      0x2096b17331fac5dcn, 0x7775b110db2591bdn, -3, 0),
    Qint.fromLimbs(0xc11e0b2a8d1e0ddbn, 0x9a631e830fd30903n, // i=154
      0xd59edb68f6b3f63bn, 0x9ede162ed215bb6bn, -3, 0),
    Qint.fromLimbs(0xc8636dcfe5e6ca0an, 0x88e72835b3292d4fn, // i=155
      0xd07fb98b088395een, 0x10b2726db3c15971n, -3, 0),
    Qint.fromLimbs(0xcd43bc6f5d51c3e8n, 0xfbfb0e3f0fd23074n, // i=156
      0x435c6598be364fabn, 0x938d2827ce902e72n, -3, 0),
    Qint.fromLimbs(0xd49f69e456cf1b79n, 0x5f53bd2e406e66e7n, // i=157
      0x7188af8f4f45b9een, 0x7ec0d7bfb6b65f0dn, -3, 0),
    Qint.fromLimbs(0xdc08b985c11e9068n, 0x3b9cd767c3b1ac52n, // i=158
      0x81fdd139ee15996cn, 0xdf9da9ae69110ecbn, -3, 0),
    Qint.fromLimbs(0xe1014558bfcda3e2n, 0x35470a74be1230ecn, // i=159
      0x7ea4f73313d9cef6n, 0x7a6dd1127f07bf9an, -3, 0),
    Qint.fromLimbs(0xe881bf932af3dac0n, 0xc524848e3443e03fn, // i=160
      0xc22bd8fede6ee351n, 0x93f48308bc589a07n, -3, 0),
    Qint.fromLimbs(0xed89ed86a44a01aan, 0x11d49f96cb88317an, // i=161
      0xb09cac07eab378a8n, 0xe6342851611cc8ben, -3, 0),
    Qint.fromLimbs(0xf52224f82557a459n, 0x8dcca8d7f17fa2a9n, // i=162
      0x330d7e7fe8c1c62an, 0x18d25c613e0e9a6dn, -3, 0),
    Qint.fromLimbs(0xfa3a589a6f9146d8n, 0x388212895529a6fan, // i=163
      0x937d820ed16d615en, 0x6bf1e0ae92585a10n, -3, 0),
    Qint.fromLimbs(0x80f572b1363487b9n, 0xf5bd0b5b3479d5f4n, // i=164
      0x501b8b4a63fd6f67n, 0x6e9f54a7361289b3n, -2, 0),
    Qint.fromLimbs(0x8389c3026ac3139bn, 0x62dda9d2270fa1f4n, // i=165
      0x29aec44c9ebb0731n, 0xee2b9479c54b01fbn, -2, 0),
    Qint.fromLimbs(0x86216b3b0b17188bn, 0x163ceae88f720f1dn, // i=166
      0x9a8ffa0ca490b651n, 0x815baea454ee87can, -2, 0),
    Qint.fromLimbs(0x8a0b3f79b3bc180fn, 0x49b55ea7d3730d7n, // i=167
      0x1f95d048ae9871b6n, 0xb7eb0007a2dfe5c0n, -2, 0),
    Qint.fromLimbs(0x8cab69dcde17d2f7n, 0x3ad1aa142b94f169n, // i=168
      0x82d7e38d0ce7657cn, 0x800bbe6769b633e0n, -2, 0),
    Qint.fromLimbs(0x8f4f0b3c44cfa2a2n, 0x586e9343c9cfdbacn, // i=169
      0x1fee2e686760d584n, 0xc0243088b56a6c0fn, -2, 0),
    Qint.fromLimbs(0x934b1089a6dc93c1n, 0xdf5bb3b60554e151n, // i=170
      0x87a486e65aa1bcd5n, 0xad047f998c197d96n, -2, 0),
    Qint.fromLimbs(0x95f783e6e49a9cfan, 0x4a5004f3ef063312n, // i=171
      0xcac9f0589aff46a5n, 0x3b2136f4975a446en, -2, 0),
    Qint.fromLimbs(0x98a78f0e9ae71d85n, 0x2cdec34784707839n, // i=172
      0x4861cab8c5ee1c94n, 0xb0ddc91e9b86138fn, -2, 0),
    Qint.fromLimbs(0x9b5b3bb5f088b766n, 0xd878bbe3d392be25n, // i=173
      0x24f04843d0f8f41n, 0xd27746bfed0adcfen, -2, 0),
    Qint.fromLimbs(0x9e1293b9998c1daan, 0x5b035eae273a855en, // i=174
      0xf58182e4db06261cn, 0x73db477d896b83f5n, -2, 0),
    Qint.fromLimbs(0xa22c8f029cfa45a9n, 0xdb5b709e0b69e773n, // i=175
      0x5e171935b5381c36n, 0x930e7dec83978f45n, -2, 0),
    Qint.fromLimbs(0xa4ed3f9de620f666n, 0x9b5e973353638c10n, // i=176
      0xd81763d28db5c039n, 0xaef301c1c91f3649n, -2, 0),
    Qint.fromLimbs(0xa7b1bf5dd4c07d4en, 0x699db68db75e9a7en, // i=177
      0x8e98852150ea76b5n, 0x2d4a158846053fd7n, -2, 0),
    Qint.fromLimbs(0xaa7a18dbdf0d44aan, 0x604884a8dd76d08an, // i=178
      0x6c40e044972eeeb2n, 0x8d4e70541a83bec5n, -2, 0),
    Qint.fromLimbs(0xad4656ddf6fd070cn, 0x9ea10260fe452ba2n, // i=179
      0x59b0b64abac9cb07n, 0x30a999bf35a66756n, -2, 0),
    Qint.fromLimbs(0xb0168457848f5f48n, 0xbb6f9fb246068d52n, // i=180
      0x3e567a3312c2443dn, 0xe963d8ddfd9f7f8bn, -2, 0),
    Qint.fromLimbs(0xb2eaac6a67005513n, 0xf4b716f6fec8156bn, // i=181
      0x2c74b8f4ed61d394n, 0x1166335bb2b54fe0n, -2, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The approximations of
   * `-log(INVERSE_3_2[j - 8128])`, for `8128 <= j <= 8256`, at index
   * `j - 8128`, with error at most `2 ** -263` (absolute) and `2 ** -256`
   * (relative) (`_LOG_INV_3_2`).
   */
  static LOG_INV_3_2 = Object.freeze([
    Qint.fromLimbs(0xff015358833c47e1n, 0xbb481c8ee1416959n, // j=8128
      0xed961f7cd039d43bn, 0x3813c435abc461e9n, -8, 1),
    Qint.fromLimbs(0xfb0933b732572a6dn, 0x214cca3dd1d4796an, // j=8129
      0x63275973180916n, 0xce33d61e9d12b379n, -8, 1),
    Qint.fromLimbs(0xf710f492711d9d26n, 0xfbc7b38b17b2019n, // j=8130
      0x53eb4b80e74f4d9fn, 0xec0f1ece69a0881n, -8, 1),
    Qint.fromLimbs(0xf31895e84b1a6be6n, 0xb76782b9e88c84cbn, // j=8131
      0x3765e2cb07bc7842n, 0x1b2970050550b17bn, -8, 1),
    Qint.fromLimbs(0xef2017b6cba9cf9an, 0x2dc85881664025b4n, // j=8132
      0xce96efdd54fdcc41n, 0xc953aa9864a2c806n, -8, 1),
    Qint.fromLimbs(0xeb2779fbfdf96874n, 0xce4ab4e678d0ed03n, // j=8133
      0x7c9ecdfd8f89db96n, 0xa637f86e778c350cn, -8, 1),
    Qint.fromLimbs(0xe72ebcb5ed08382bn, 0xb60585f4c4bb6062n, // j=8134
      0x1caec15031f4dc54n, 0x197d0a42fdccbac4n, -8, 1),
    Qint.fromLimbs(0xe335dfe2a3a69c2bn, 0x59bcffe9d5650564n, // j=8135
      0x50c342f5fce295a8n, 0xac842dc0defcda11n, -8, 1),
    Qint.fromLimbs(0xdf3ce3802c7647cdn, 0x3602021fa93b1e18n, // j=8136
      0x4f178f6a8fbb9ca5n, 0x4f07c79076670299n, -8, 1),
    Qint.fromLimbs(0xdb43c78c91ea3e8cn, 0x9944002534d09b3dn, // j=8137
      0x2354c6de776e85abn, 0x7bfb018bb7288d07n, -8, 1),
    Qint.fromLimbs(0xd74a8c05de46ce3an, 0x87aa95782311a277n, // j=8138
      0x2ba2456733804a75n, 0x33512ca3a3f6fe2bn, -8, 1),
    Qint.fromLimbs(0xd35130ea1ba18930n, 0xb88be10313a1303cn, // j=8139
      0xc17153c5ab3b0225n, 0xe1f11ff3205d196en, -8, 1),
    Qint.fromLimbs(0xcf57b63753e14083n, 0xad54bc31433dddban, // j=8140
      0x3d675807b776c8c3n, 0x50075ac879e03385n, -8, 1),
    Qint.fromLimbs(0xcb5e1beb90bdfe33n, 0xe1b7d813e3f825e0n, // j=8141
      0xd24faf76303783f0n, 0x55ff6c2398186fben, -8, 1),
    Qint.fromLimbs(0xc7646204dbc0ff5en, 0x14f8c1be7370f218n, // j=8142
      0xb165fd239443b62cn, 0x237e837cc1f0bdfbn, -8, 1),
    Qint.fromLimbs(0xc36a88813e44ae6an, 0xac27c5a6139cd30cn, // j=8143
      0x3e814a96bc97e05en, 0xa2417a23566b2cd7n, -8, 1),
    Qint.fromLimbs(0xbf708f5ec1749d3cn, 0x2d23a0744e00f594n, // j=8144
      0x68f9c68b2e5248n, 0x1d701478d6f6c2b6n, -8, 1),
    Qint.fromLimbs(0xbb76769b6e4d7f5cn, 0xd235e25fb9644c30n, // j=8145
      0x869c4dd8468b27den, 0x605b72cc1d8025bcn, -8, 1),
    Qint.fromLimbs(0xb77c3e354d9d242bn, 0x361ee0bcb5db0449n, // j=8146
      0x567cab7f031b369n, 0xd9bec487ee14afebn, -8, 1),
    Qint.fromLimbs(0xb381e62a68027106n, 0x18660815da3d7962n, // j=8147
      0xd14621e31d9f0de1n, 0x8fbb93f3b4e5b10en, -8, 1),
    Qint.fromLimbs(0xaf876e78c5ed5b77n, 0x39c357b6bfdf81b4n, // j=8148
      0xf2591df10cea40d0n, 0x730872806a501e6en, -8, 1),
    Qint.fromLimbs(0xab8cd71e6f9ee35dn, 0x5076c62c951204f5n, // j=8149
      0xb058f99c8186daa4n, 0xae0d7dcbc2a675abn, -8, 1),
    Qint.fromLimbs(0xa79220196d290d15n, 0x146244d643f7fa2an, // j=8150
      0x90fee0b93d40db31n, 0xe67bce480f351d7bn, -8, 1),
    Qint.fromLimbs(0xa3974967c66edba1n, 0x62bb0f3208d9a1ban, // j=8151
      0xcdd5aab43dfdb463n, 0x9338ef1dac85e113n, -8, 1),
    Qint.fromLimbs(0x9f9c530783244ad2n, 0x7926e92808bd580cn, // j=8152
      0x9a874314df180c72n, 0x2272c79abfdb422cn, -8, 1),
    Qint.fromLimbs(0x9ba13cf6aace496cn, 0x4819e620d5fcc067n, // j=8153
      0x9066b677760637d4n, 0x308f6e39ffa6ca4cn, -8, 1),
    Qint.fromLimbs(0x97a6073344c2b34bn, 0xdc494943d427214en, // j=8154
      0x423f0610339ed04bn, 0x185c41879a1a0e44n, -8, 1),
    Qint.fromLimbs(0x93aab1bb58284b8bn, 0xdf0805c4161e404bn, // j=8155
      0xb467a7c6839cc262n, 0x831c3f31eb48d551n, -8, 1),
    Qint.fromLimbs(0x8faf3c8cebf6b6a8n, 0x2d615caaa0514c3bn, // j=8156
      0xf729c68cd270f129n, 0xaab9342f19cba76cn, -8, 1),
    Qint.fromLimbs(0x8bb3a7a606f674a0n, 0x85c60c12eca0aedbn, // j=8157
      0xa3fb0e5c1d39e0e8n, 0x1dca7781b6e7202fn, -8, 1),
    Qint.fromLimbs(0x87b7f304afc0db1an, 0x4c207a522524f8den, // j=8158
      0x3d54277ac7f378a6n, 0xa5d1bbca5392d277n, -8, 1),
    Qint.fromLimbs(0x83bc1ea6ecc00f81n, 0x64243e02c6215a4en, // j=8159
      0xb38c33565546e35cn, 0x19646b6a5fd02489n, -8, 1),
    Qint.fromLimbs(0xff805515885e0250n, 0x435ab4da6a5bb48cn, // j=8160
      0xcd29dd6d72582491n, 0xba6e335a1a33227fn, -9, 1),
    Qint.fromLimbs(0xf7882d5c7832c6ccn, 0x9e06fc84b6ea5e24n, // j=8161
      0x699801dab452e328n, 0x96dc3d1e75ba8032n, -9, 1),
    Qint.fromLimbs(0xef8fc61eb4b74f6en, 0x91ab122ee427cfb4n, // j=8162
      0x8862e24ccd48f678n, 0x95fa76270a5d0366n, -9, 1),
    Qint.fromLimbs(0xe7971f584945efaen, 0x5f832513e3211642n, // j=8163
      0xa65998dde4dd76e0n, 0xbbb102dc658c60n, -9, 1),
    Qint.fromLimbs(0xdf9e390540da5fben, 0x5e7b48cfeeb85aa7n, // j=8164
      0xbcaca74cb74df3d2n, 0x55bfb0c4fdd76008n, -9, 1),
    Qint.fromLimbs(0xd7a51321a611b0c1n, 0xb36a9f58eb4ccd07n, // j=8165
      0x8770a2e82b32cf54n, 0xc9fdca283fb5d971n, -9, 1),
    Qint.fromLimbs(0xcfabada9832a4101n, 0x3360751e43c7af35n, // j=8166
      0x5d10db5217ec2ab8n, 0xc60248447782dce7n, -9, 1),
    Qint.fromLimbs(0xc7b20898e203b01en, 0x6fab78aca91193cbn, // j=8167
      0x5e4d97ba155a9de6n, 0xcdd79f978d1afd7bn, -9, 1),
    Qint.fromLimbs(0xbfb823ebcc1ed344n, 0xeb432409cffdad8dn, // j=8168
      0x568dc2013b32ced6n, 0x72b53615be59209en, -9, 1),
    Qint.fromLimbs(0xb7bdff9e4a9da959n, 0x793b5acf3a336461n, // j=8169
      0x9cffddada1c113a2n, 0xb54d414e644993a8n, -9, 1),
    Qint.fromLimbs(0xafc39bac66434f27n, 0xc3ea2cd93f316b33n, // j=8170
      0xbfcaabcf0318ef95n, 0x85a480f694e7b857n, -9, 1),
    Qint.fromLimbs(0xa7c8f8122773f38dn, 0xfc679a28e9d9f212n, // j=8171
      0x487785d971aec0afn, 0x61cbdae5b7255821n, -9, 1),
    Qint.fromLimbs(0x9fce14cb9634cba6n, 0xb20f215bd3b58c60n, // j=8172
      0xd8ba6eedf272eeb0n, 0x574dfcf4f87b33e8n, -9, 1),
    Qint.fromLimbs(0x97d2f1d4ba2c06f0n, 0xd1aacedcefe9d376n, // j=8173
      0xb21c7fe4cdbc5967n, 0xd35c35c4241c3714n, -9, 1),
    Qint.fromLimbs(0x8fd78f299aa0c375n, 0xcbef6fac33691e95n, // j=8174
      0x466fab846a1e3e70n, 0xef6ef4000ffc2f4bn, -9, 1),
    Qint.fromLimbs(0x87dbecc63e7b01edn, 0xe2f1775134c8da75n, // j=8175
      0x134f09715ee9c6cfn, 0x48be7593379645aan, -9, 1),
    Qint.fromLimbs(0xffc0154d588733c5n, 0x3c742a7c76356395n, // j=8176
      0xb1d845d134023d8en, 0x66ad982559cdd0cen, -10, 1),
    Qint.fromLimbs(0xefc7d18dd4485b9en, 0xca47c52b7d7ffce2n, // j=8177
      0x13c8ea71e3d8fe30n, 0x8edd8e108ea7f135n, -10, 1),
    Qint.fromLimbs(0xdfcf0e45fbce3e80n, 0x7e4cfbd830393b87n, // j=8178
      0x83304a61505642d8n, 0xceeccccf5069ebf8n, -10, 1),
    Qint.fromLimbs(0xcfd5cb6dd9ef05ddn, 0x7370ae83f9e72748n, // j=8179
      0x140f4a016e0c0d28n, 0x5aea5efc41fa18fdn, -10, 1),
    Qint.fromLimbs(0xbfdc08fd78c229b9n, 0xe6dbb624f9739781n, // j=8180
      0xbbd85b81581c98f8n, 0xe1340de77cd6a600n, -10, 1),
    Qint.fromLimbs(0xafe1c6ece1a058ddn, 0x97fa2fd0c9dc723dn, // j=8181
      0x998985ef1e4636e0n, 0x306c5597c846f0b9n, -10, 1),
    Qint.fromLimbs(0x9fe705341d236102n, 0x7199cd06ae5d39b3n, // j=8182
      0x67da60b1a110ff9n, 0x14c940c27f248cedn, -10, 1),
    Qint.fromLimbs(0x8febc3cb332616ffn, 0x7b6d1248c3e1fd3fn, // j=8183
      0xd8ceb8a313143c9cn, 0xe1449e20d24508b2n, -10, 1),
    Qint.fromLimbs(0xffe0055455887de0n, 0x26828c92649a3a38n, // j=8184
      0xc3585d8bbd3ac1b8n, 0xd315929badc83115n, -11, 1),
    Qint.fromLimbs(0xdfe7839214b4e8aen, 0xda6959f7f0e01bf0n, // j=8185
      0x3ff9151061ec91aan, 0x8f307c96ffa40bban, -11, 1),
    Qint.fromLimbs(0xbfee023faf0c2480n, 0xb47505bfa5a03b06n, // j=8186
      0x2b8ff7c8377c9037n, 0x6cd9392c0d17528bn, -11, 1),
    Qint.fromLimbs(0x9ff3814d2e4a36b2n, 0xa8740b91c95df537n, // j=8187
      0x5526081fe3d93a56n, 0x3f68c3cd00e45f8bn, -11, 1),
    Qint.fromLimbs(0xfff0015535588833n, 0x3c56c598c659c2a2n, // j=8188
      0xf5c74f2f07e4f272n, 0xc451b2e04ebd63een, -12, 1),
    Qint.fromLimbs(0xbff7008ff5e0c257n, 0x379eba7e6465ff63n, // j=8189
      0x3535a7e74bbb0089n, 0x937a324b4307d36n, -12, 1),
    Qint.fromLimbs(0xfff8005551558885n, 0xde026e271ee0549cn, // j=8190
      0x8cd0b8002d083c9bn, 0x2e9198222f25f83cn, -13, 1),
    Qint.fromLimbs(0x0n, 0x0n, // j=8191
      0x0n, 0x0n, 255, 1),
    Qint.fromLimbs(0x0n, 0x0n, // j=8192
      0x0n, 0x0n, 255, 1),
    Qint.fromLimbs(0xc004802401440c26n, 0xdfeb485085f6f453n, // j=8193
      0xb62f8fe41e621f91n, 0x274178d2188f9ea7n, -13, 0),
    Qint.fromLimbs(0xa00640535a37a37an, 0x6bc1e20eac8448b4n, // j=8194
      0xdf9f60ec72f7062n, 0x6f190de53deca5e8n, -12, 0),
    Qint.fromLimbs(0xe00c40e4bd6e4efdn, 0xc72446cc1bf728bdn, // j=8195
      0x5e7d3be7e456c8a7n, 0x180e4b0fc869da77n, -12, 0),
    Qint.fromLimbs(0x900a20f319a3e273n, 0x569b26aaa485ea5bn, // j=8196
      0xf5e4d6d9243bca81n, 0x2714208ba14d04c8n, -11, 0),
    Qint.fromLimbs(0xb00f21bbe3e388een, 0x5f69768284463b9bn, // j=8197
      0x18baa187613466fn, 0x5b94041491764cd7n, -11, 0),
    Qint.fromLimbs(0xd01522dcc4f87991n, 0x14d9d76196d8043an, // j=8198
      0x179e870f7485c2ebn, 0x7931552a9aec92fbn, -11, 0),
    Qint.fromLimbs(0xf01c2465c5e61b6fn, 0x661e135f49a47c40n, // j=8199
      0x42882a135aa4aa82n, 0x82166812bed98c2dn, -11, 0),
    Qint.fromLimbs(0x881213337898871en, 0x9a31ba0cbc030352n, // j=8200
      0xdc58134f3ce2ed6en, 0x6c0826bdc4127939n, -10, 0),
    Qint.fromLimbs(0x98169478296fad41n, 0x7ad1e9c315328f7dn, // j=8201
      0xcc0b6a758f391573n, 0xa0bdfad5f77c4a7fn, -10, 0),
    Qint.fromLimbs(0xa81b9608fc3c50ecn, 0xf105b66ec4703eden, // j=8202
      0x76406288c82a0e9cn, 0xc06e5c3eaccc9b65n, -10, 0),
    Qint.fromLimbs(0xb82117edf8832797n, 0xd6aef30cd312169an, // j=8203
      0x24ed9892618f8da1n, 0x6091c8f53e42724en, -10, 0),
    Qint.fromLimbs(0xc8271a2f2689e388n, 0xe6e2acf8f4d4c249n, // j=8204
      0x830dad0cbcb297den, 0x6f8eeb67afc8978dn, -10, 0),
    Qint.fromLimbs(0xd82d9cd48f574c00n, 0x28bb3cd9f2a65fb4n, // j=8205
      0x9c8f264a305434a2n, 0x719267af576b8da7n, -10, 0),
    Qint.fromLimbs(0xe8349fe63cb35564n, 0x224a96f5a7471c45n, // j=8206
      0xd39ed746e5b2ba94n, 0xdb742c4b8aeaa82en, -10, 0),
    Qint.fromLimbs(0xf83c236c39273972n, 0xd462b63756c87e80n, // j=8207
      0x157ee3bffb879ef4n, 0x9e384ccad23b6068n, -10, 0),
    Qint.fromLimbs(0x842213b747fec7bbn, 0x3ff51287882500edn, // j=8208
      0x124d4848d57cf1e2n, 0xca3575b044a7e9d6n, -9, 0),
    Qint.fromLimbs(0x8c2655faa6a1323fn, 0x1ab9679b55f78a6an, // j=8209
      0x84963a91b59a785cn, 0xf77577a5e4380677n, -9, 0),
    Qint.fromLimbs(0x942ad8843ee1a9cdn, 0x17e4b7ac6c600cb4n, // j=8210
      0x6767118f1a71745bn, 0x98a85668eda9496fn, -9, 0),
    Qint.fromLimbs(0x9c2f9b581787cf0dn, 0xfd1a09c848e3950dn, // j=8211
      0xe0e66fad558345dbn, 0xd0914651b6655eb2n, -9, 0),
    Qint.fromLimbs(0xa4349e7a37bc21edn, 0x318b2ddd9d0a33b3n, // j=8212
      0x9dd7a4359a20f4aen, 0x176ea6faed5bf263n, -9, 0),
    Qint.fromLimbs(0xac39e1eea7080dbcn, 0x9dd91e52c79fd070n, // j=8213
      0x184596be172aa3d1n, 0x8a86b1bb367fee8n, -9, 0),
    Qint.fromLimbs(0xb43f65b96d55f55an, 0x72de1d99ce252efdn, // j=8214
      0x149ec47368e2b10fn, 0xb294ccdf83577dc0n, -9, 0),
    Qint.fromLimbs(0xbc4529de92f13f58n, 0xd7bd1d62ef25480dn, // j=8215
      0x7b1a44d708e0875bn, 0x83a3462cb58566dan, -9, 0),
    Qint.fromLimbs(0xc44b2e6220866227n, 0x7f921124f1ecb59en, // j=8216
      0x7696655fbc6715a6n, 0xb820b79a7e7be96fn, -9, 0),
    Qint.fromLimbs(0xcc5173481f22f03fn, 0x271ee1cd6d5cdf9dn, // j=8217
      0x808228274a503b4bn, 0x3ec027918b227262n, -9, 0),
    Qint.fromLimbs(0xd457f8949835a44en, 0xfad0cc8b5faea8cbn, // j=8218
      0xa39dee1517d770f7n, 0x87b62eb6a5071ae6n, -9, 0),
    Qint.fromLimbs(0xdc5ebe4b958e6d6bn, 0xe57a0acb9d5cd4den, // j=8219
      0xd926113c7cf9cae4n, 0x2cc6a626c5980669n, -9, 0),
    Qint.fromLimbs(0xe465c471215e7b41n, 0xc81bb5a8d789f443n, // j=8220
      0x8c30a4efa2085a91n, 0xd8416fa14d8a0531n, -9, 0),
    Qint.fromLimbs(0xec6d0b0946384a46n, 0x9b1beb40437575f4n, // j=8221
      0x86e839aee0bd3623n, 0x447c2a52014276c5n, -9, 0),
    Qint.fromLimbs(0xf47492180f0fafefn, 0x7944509046652d98n, // j=8222
      0xb65fa4f60aca7f76n, 0x4229769700e69546n, -9, 0),
    Qint.fromLimbs(0xfc7c59a18739e6e7n, 0x94e51ebff53a2f15n, // j=8223
      0x12a476e601733b9fn, 0xe7eb2f0e037ceedbn, -9, 0),
    Qint.fromLimbs(0x824230d4dd36cda4n, 0x8bbc7f765b13ebben, // j=8224
      0x68772abd1ce3258cn, 0xe7cf18b488213d56n, -8, 0),
    Qint.fromLimbs(0x8646551a5a617b6bn, 0xf61305ef7390939cn, // j=8225
      0x1819673e1d680b66n, 0x3bb660c119045dcbn, -8, 0),
    Qint.fromLimbs(0x8a4a99a34159d69fn, 0x3abc32a78afd4b7an, // j=8226
      0xea68f0383acd9ff4n, 0xe7d3305627ebab51n, -8, 0),
    Qint.fromLimbs(0x8e4efe71988d8426n, 0x17596a598cb29436n, // j=8227
      0x3dddd5d01649b409n, 0x314d41b7d5759903n, -8, 0),
    Qint.fromLimbs(0x92538387669afa1bn, 0x1c890bee9a9d743cn, // j=8228
      0x7139a25d67ed976cn, 0x715b9888be5228e7n, -8, 0),
    Qint.fromLimbs(0x965828e6b25185ecn, 0xeaafbd07b543145cn, // j=8229
      0xb28914b789a13376n, 0xc286d314221430a0n, -8, 0),
    Qint.fromLimbs(0x9a5cee9182b15280n, 0x6517bc4112d64b17n, // j=8230
      0x3e099f46da82a60fn, 0x5ac8c579eeb8644cn, -8, 0),
    Qint.fromLimbs(0x9e61d489deeb6e53n, 0xdb94a1dfd653d3a5n, // j=8231
      0x46503739bf42fb2en, 0xeabea04e3ce90eedn, -8, 0),
    Qint.fromLimbs(0xa266dad1ce61d1a3n, 0x2ada01ce7ed3607fn, // j=8232
      0x99d41a958f292523n, 0x2b08613964628dc6n, -8, 0),
    Qint.fromLimbs(0xa66c016b58a7648cn, 0xd3b36c029ea7bb5dn, // j=8233
      0x36f49e73617ad152n, 0x967313472d10eeeen, -8, 0),
    Qint.fromLimbs(0xaa71485885800538n, 0x94c529f32403828n, // j=8234
      0x253f332743a0ff31n, 0x6548b3ed5877119an, -8, 0),
    Qint.fromLimbs(0xae76af9b5ce08dfbn, 0xb6b6676248bba138n, // j=8235
      0xb6c98155115da0b7n, 0x6fcf6732c378b707n, -8, 0),
    Qint.fromLimbs(0xb27c3735e6eedb86n, 0x7bdd0c2a9c7a679an, // j=8236
      0x5fb1c32c4c750e98n, 0xb5b84cc7549d184an, -8, 0),
    Qint.fromLimbs(0xb47f0724b1906935n, 0x23deb274e953a258n, // j=8237
      0x990d7e42e0f2ed1bn, 0xe6c4e93f7ba138fen, -8, 0),
    Qint.fromLimbs(0xb884bf4697559ffan, 0xdae7e343fa859415n, // j=8238
      0x5e4e41c1b5e85e4an, 0xf82d9009ecaad498n, -8, 0),
    Qint.fromLimbs(0xbc8a97c544fdd5ebn, 0x17759bff5c717992n, // j=8239
      0x949294749166f218n, 0x780bea6b173a668dn, -8, 0),
    Qint.fromLimbs(0xc09090a2c35aa070n, 0x52e7e4dde874dacdn, // j=8240
      0xa952b40de6b303a6n, 0x46e9f250087d1466n, -8, 0),
    Qint.fromLimbs(0xc496a9e11b6eb30cn, 0xa88971f8277a4d10n, // j=8241
      0xcc6e1825f856fe70n, 0x18193291e2b36381n, -8, 0),
    Qint.fromLimbs(0xc89ce382566de587n, 0x269de85f0df92587n, // j=8242
      0xe65771fd08853e31n, 0xa9b4b0681339900n, -8, 0),
    Qint.fromLimbs(0xcca33d887dbd3a1an, 0x180d255422c3377cn, // j=8243
      0x35564b2dfc6a51ccn, 0xad4c9d66d29442ban, -8, 0),
    Qint.fromLimbs(0xd0a9b7f59af2e3a2n, 0x46da70925ee85c05n, // j=8244
      0x7b96716bbe5fc916n, 0x949df14f9331856dn, -8, 0),
    Qint.fromLimbs(0xd4b052cbb7d64bcfn, 0x37968ceafaf7b452n, // j=8245
      0x866ac7791182f8a4n, 0x879a1365f37550b8n, -8, 0),
    Qint.fromLimbs(0xd8b70e0cde601954n, 0x5dfba4cfdd38a058n, // j=8246
      0xc04093a8c6018f91n, 0x343b553466b61759n, -8, 0),
    Qint.fromLimbs(0xdcbde9bb18ba361bn, 0x4ae21abe75d5a19an, // j=8247
      0xd62f6d57c561e135n, 0x49b45337d2f46eb8n, -8, 0),
    Qint.fromLimbs(0xe0c4e5d8713fd576n, 0xd3bd4fd98a1e6fe5n, // j=8248
      0x625d637fcaa83aa9n, 0x32bb34856444782cn, -8, 0),
    Qint.fromLimbs(0xe4cc0266f27d7a57n, 0x33cf7d5ebfb93ad3n, // j=8249
      0x6a8d8f7f711ab809n, 0xe15b1d297f6f796cn, -8, 0),
    Qint.fromLimbs(0xe8d33f68a730fd7fn, 0x2743c805a4928086n, // j=8250
      0x8923300474737280n, 0xd02a66f2f0de4befn, -8, 0),
    Qint.fromLimbs(0xecda9cdf9a4993ban, 0x5dbeb9795455a5n, // j=8251
      0x5b168ca67fe36520n, 0xaf0629427a97e44fn, -8, 0),
    Qint.fromLimbs(0xf0e21acdd6e7d412n, 0xb6ed80852ae6fd62n, // j=8252
      0xdfbedfa9caad16a4n, 0x5f822584035372e8n, -8, 0),
    Qint.fromLimbs(0xf4e9b935685dbe0bn, 0xf237cff1acb306b3n, // j=8253
      0x8557e05d2318ee0n, 0x5453667bec383296n, -8, 0),
    Qint.fromLimbs(0xf8f178185a2ebfd9n, 0xd81648249cece4cn, // j=8254
      0x3f4609735b1102e2n, 0x295ae12732b36dafn, -8, 0),
    Qint.fromLimbs(0xfcf95778b80fbc98n, 0x176cd56887ac7fe8n, // j=8255
      0xaa02e8447626768dn, 0x553f90bb90928bc4n, -8, 0),
    Qint.fromLimbs(0x8080abac46f38946n, 0x662d417ced007a45n, // j=8256
      0xc0be1062bd88c8e8n, 0xe925964e76028722n, -7, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The 256-bit nearest approximations of
   * `2 ** (i / 64)`, for `0 <= i < 64`, with error at most `2 ** -256`, both
   * absolute and relative (`T1_3`).
   */
  static T1_3 = Object.freeze([
    Qint.fromLimbs(0x8000000000000000n, 0x0n,
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x8164d1f3bc030773n, 0x7be56527bd14def4n,
      0x9eb851655e2e5c4dn, 0xd08075ac1f200e4cn, 0, 0),
    Qint.fromLimbs(0x82cd8698ac2ba1d7n, 0x3e2a475b46520bffn,
      0x29f1a4afbefa5d7cn, 0x2502f15067378a17n, 0, 0),
    Qint.fromLimbs(0x843a28c3acde4046n, 0x1af92eca13fd1582n,
      0xd96b414ec4c9d06n, 0x806bddad09d9c4a3n, 0, 0),
    Qint.fromLimbs(0x85aac367cc487b14n, 0xc5c95b8c2154c1b2n,
      0x148a0459e7585151n, 0x5d42b362af1ee859n, 0, 0),
    Qint.fromLimbs(0x871f61969e8d1010n, 0x3a1727c57b52a956n,
      0x259ac58894f4fcb3n, 0x5229a7352c9b247bn, 0, 0),
    Qint.fromLimbs(0x88980e8092da8527n, 0x5df8d76c98c67562n,
      0xe623d58b3772ba13n, 0x8bc3587fb118c94dn, 0, 0),
    Qint.fromLimbs(0x8a14d575496efd9an, 0x80ca1d92c3680c2n,
      0x259c4df53d76e910n, 0xe9c32d22e935007dn, 0, 0),
    Qint.fromLimbs(0x8b95c1e3ea8bd6e6n, 0xfbe4628758a53c90n,
      0x1aa84ffbebac349fn, 0x91e135ee84a3f734n, 0, 0),
    Qint.fromLimbs(0x8d1adf5b7e5ba9e5n, 0xb4c7b4968e41ad36n,
      0x183926ae7d718dc2n, 0x724a166325437476n, 0, 0),
    Qint.fromLimbs(0x8ea4398b45cd53c0n, 0x2dc0144c8783d4c5n,
      0xa11037230b367828n, 0xeb90ce3700bf59b6n, 0, 0),
    Qint.fromLimbs(0x9031dc431466b1dcn, 0x775814a8494e87e2n,
      0x43e90e15c2002132n, 0x6f398dfe3f7903f1n, 0, 0),
    Qint.fromLimbs(0x91c3d373ab11c336n, 0xfd6d8e0ae5ac9d8n,
      0x1942b34816fb4f26n, 0xf1203caf65bfb9b9n, 0, 0),
    Qint.fromLimbs(0x935a2b2f13e6e92bn, 0xd339940e9d924ee7n,
      0x2748c36eeaffa273n, 0x583eab6852a22bb1n, 0, 0),
    Qint.fromLimbs(0x94f4efa8fef70961n, 0x2e8afad12551de54n,
      0x4856046901ff6c05n, 0x35fb634c2e63a0fn, 0, 0),
    Qint.fromLimbs(0x96942d3720185a00n, 0x48ea9b683a9c22c4n,
      0xe0e68d9f200c5358n, 0x9a22b1526bb6a2e4n, 0, 0),
    Qint.fromLimbs(0x9837f0518db8a96fn, 0x46ad23182e42f6f6n,
      0x5e139a1b14fa8178n, 0xd78b65cbefa7bb70n, 0, 0),
    Qint.fromLimbs(0x99e0459320b7fa64n, 0xe43086cb34b5fcaen,
      0x8ac981ca9ceca6b3n, 0x1560e51a5df911dcn, 0, 0),
    Qint.fromLimbs(0x9b8d39b9d54e5538n, 0xa2a817a2a3cc3f1fn,
      0x928b5fce34cdf21n, 0x9769d9b0a908a786n, 0, 0),
    Qint.fromLimbs(0x9d3ed9a72cffb750n, 0xde494cf050e99b0bn,
      0x1ff17c29677589a0n, 0x33a6fe2d4fd53e8an, 0, 0),
    Qint.fromLimbs(0x9ef5326091a111adn, 0xa0911f09ebb9fdd1n,
      0x65c15c122133e2a2n, 0x21f977fe7c7fa118n, 0, 0),
    Qint.fromLimbs(0xa0b0510fb9714fc2n, 0x192dc79edb0fd9a9n,
      0x782a0735d02b1a20n, 0x9f33f7bc78dc629fn, 0, 0),
    Qint.fromLimbs(0xa27043030c496818n, 0x9b7a04ef80cfdea7n,
      0x9da4384dbc2c8eaen, 0x5a7a799221808de9n, 0, 0),
    Qint.fromLimbs(0xa43515ae09e6809en, 0xd1db4831781e1een,
      0xbae743abfbc07376n, 0x4c72418596cc5bd0n, 0, 0),
    Qint.fromLimbs(0xa5fed6a9b15138ean, 0x1cbd7f621710701bn,
      0x1dd170ace2bcfc17n, 0x2589c98a8290d3f0n, 0, 0),
    Qint.fromLimbs(0xa7cd93b4e9653569n, 0x9ec5b4d5039f72afn,
      0x1424bd194d3999en, 0xdd30939a1d1e929cn, 0, 0),
    Qint.fromLimbs(0xa9a15ab4ea7c0ef8n, 0x541e24ec3531fa73n,
      0x3951f214c02d824an, 0x325c9e2203504517n, 0, 0),
    Qint.fromLimbs(0xab7a39b5a93ed337n, 0x658023b2759e0079n,
      0x7ad59ec00ebe6393n, 0x967357d6b36df9f8n, 0, 0),
    Qint.fromLimbs(0xad583eea42a14ac6n, 0x4980a8c8f59a2ec4n,
      0x6be409407034fdedn, 0xb165f141833a67dan, 0, 0),
    Qint.fromLimbs(0xaf3b78ad690a4374n, 0xdf26101ccbb35032n,
      0xa4502c14f429ded9n, 0x5a8c73beaa946990n, 0, 0),
    Qint.fromLimbs(0xb123f581d2ac258fn, 0x87d037e96d215d8en,
      0x757cfb9913adc577n, 0x97ced890d5b0b0c0n, 0, 0),
    Qint.fromLimbs(0xb311c412a9112489n, 0x3ecf14dc798a519bn,
      0xfa6e051d6f8bc3ffn, 0xba1e54cf684354dfn, 0, 0),
    Qint.fromLimbs(0xb504f333f9de6484n, 0x597d89b3754abe9fn,
      0x1d6f60ba893ba84cn, 0xed17ac8583339915n, 0, 0),
    Qint.fromLimbs(0xb6fd91e328d17791n, 0x7165f0ddd541a59n,
      0xf88abbe777df360en, 0x20850e774a86cd8fn, 0, 0),
    Qint.fromLimbs(0xb8fbaf4762fb9ee9n, 0x1b879778566b65a1n,
      0xa5ab16cf451056edn, 0x322d7893ed4da9a8n, 0, 0),
    Qint.fromLimbs(0xbaff5ab2133e45fbn, 0x74d519d24593838cn,
      0x2f30d0bdcaa516dn, 0x6c373a75c2828202n, 0, 0),
    Qint.fromLimbs(0xbd08a39f580c36ben, 0xa8811fb66d0faf7an,
      0x15b34bbcb0298f41n, 0xd9a4be023ece032n, 0, 0),
    Qint.fromLimbs(0xbf1799b67a731082n, 0xe815d0abcbf0b850n,
      0xa13fc7e6faf9c830n, 0x83ea957596be426dn, 0, 0),
    Qint.fromLimbs(0xc12c4cca66709456n, 0x7c457d59a50087b5n,
      0x6b2e5dd607a9969cn, 0xdefefee72ae7a33dn, 0, 0),
    Qint.fromLimbs(0xc346ccda24976407n, 0x20ec856128b83a42n,
      0x6b9f89b7dabbcb2bn, 0x5b718d616c4fef19n, 0, 0),
    Qint.fromLimbs(0xc5672a115506daddn, 0x3e2ad0c964dd9f37n,
      0x6b0f939998251a36n, 0xc7686006e4e6c093n, 0, 0),
    Qint.fromLimbs(0xc78d74c8abb9b15cn, 0xc13a2e3976c0277en,
      0x4da570a2c574a304n, 0xcea65224bc9900d0n, 0, 0),
    Qint.fromLimbs(0xc9b9bd866e2f27a2n, 0x80e1f92a0511697en,
      0x257ac0db1f419377n, 0xf4dd023ff93c7ffbn, 0, 0),
    Qint.fromLimbs(0xcbec14fef2727c5cn, 0xf4907c8f45ebf6dcn,
      0xeb8a25b7b40c0426n, 0x639aa6f940962626n, 0, 0),
    Qint.fromLimbs(0xce248c151f8480e3n, 0xe235838f95f2c6edn,
      0x6f28610b8c36485an, 0x2bbd398af35c079fn, 0, 0),
    Qint.fromLimbs(0xd06333daef2b2594n, 0xd6d45c6559a4d502n,
      0x11546d3ea28976d6n, 0x2a33269ab05c3e5dn, 0, 0),
    Qint.fromLimbs(0xd2a81d91f12ae45an, 0x12248e57c3de4028n,
      0x52029c0b81f7be57n, 0xfa7663033f05357bn, 0, 0),
    Qint.fromLimbs(0xd4f35aabcfedfa1fn, 0x5921deffa6262c5an,
      0xb8e7a32e5783da5cn, 0xfa628009459a2417n, 0, 0),
    Qint.fromLimbs(0xd744fccad69d6af4n, 0x39a68bb9902d3fden,
      0x1d733af522058b16n, 0xb5c13ada0e77829an, 0, 0),
    Qint.fromLimbs(0xd99d15c278afd7b5n, 0xfe873deca3e12babn,
      0xc0edda4d891be43dn, 0xb70cfbb1bdf6eb5dn, 0, 0),
    Qint.fromLimbs(0xdbfbb797daf23755n, 0x3d840d5a9e29aa64n,
      0x481e1ab725b12d56n, 0x613b0d1dbfa0d717n, 0, 0),
    Qint.fromLimbs(0xde60f4825e0e9123n, 0xdd07a2d9e8466859n,
      0x1438495eacdf256n, 0xcc2490c8643ef6b4n, 0, 0),
    Qint.fromLimbs(0xe0ccdeec2a94e111n, 0x65895048dd333can,
      0x224b251b33092002n, 0x1cb99d3f1ff298a2n, 0, 0),
    Qint.fromLimbs(0xe33f8972be8a5a51n, 0x9bfe90795980eecn,
      0xf358a8d368fceaean, 0xfa8fcbb2e85b853fn, 0, 0),
    Qint.fromLimbs(0xe5b906e77c8348a8n, 0x1e5e8f4a4edbb0ecn,
      0xaacd6065b6e9f6acn, 0xcefcd5b62a14b818n, 0, 0),
    Qint.fromLimbs(0xe8396a503c4bdc68n, 0x791790d0ac70c7ddn,
      0xfe312f84fa665204n, 0x3a1c6473409c261dn, 0, 0),
    Qint.fromLimbs(0xeac0c6e7dd24392en, 0xd02d75b3706e54fan,
      0xc4faace043b7f91cn, 0x17d8d1e8ca31880bn, 0, 0),
    Qint.fromLimbs(0xed4f301ed9942b84n, 0x600d2db6a64bfb12n,
      0x3787630a764ae4c9n, 0xc8e7c95b06416e6dn, 0, 0),
    Qint.fromLimbs(0xefe4b99bdcdaf5cbn, 0x46561cf6948db912n,
      0xd4a277eaddaa925cn, 0x9392870834f21a53n, 0, 0),
    Qint.fromLimbs(0xf281773c59ffb139n, 0xe8980a9cc8f47a4bn,
      0x2cf0b49df0bd70e9n, 0x7c43b0ea5d43228dn, 0, 0),
    Qint.fromLimbs(0xf5257d152486cc2cn, 0x7b9d0c7aed980fc3n,
      0x6f510308677709f5n, 0xbdd80329364aa2a0n, 0, 0),
    Qint.fromLimbs(0xf7d0df730ad13bb8n, 0xfe90d496d60fb6ean,
      0xe914ffb4723793f1n, 0xef6797b5a11efb7cn, 0, 0),
    Qint.fromLimbs(0xfa83b2db722a033an, 0x7c25bb14315d7fccn,
      0x8006fe21a95d14dcn, 0x4844b29bf4af18e8n, 0, 0),
    Qint.fromLimbs(0xfd3e0c0cf486c174n, 0x853f3a5931e0ee03n,
      0x61b7bb285a60791n, 0x9d2285b6754edd61n, 0, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The 256-bit nearest approximations of
   * `2 ** (i / 2 ** 12)`, for `0 <= i < 64`, with error at most `2 ** -256`,
   * both absolute and relative (`T2_3`).
   */
  static T2_3 = Object.freeze([
    Qint.fromLimbs(0x8000000000000000n, 0x0n,
      0x0n, 0x0n, 0, 0),
    Qint.fromLimbs(0x80058baf7fee3b5dn, 0x1c718b38e549cb93n,
      0x34a318717a85d198n, 0x945b3ca6120b7d55n, 0, 0),
    Qint.fromLimbs(0x800b179c82028fd0n, 0x945e54e2ae18f2f0n,
      0x36ee988aaff03620n, 0x76cc37ff9584ce15n, 0, 0),
    Qint.fromLimbs(0x8010a3c708e73282n, 0x2b96d62d51c15a07n,
      0x68b51f6090715cdan, 0xe7a99fea0d150e10n, 0, 0),
    Qint.fromLimbs(0x8016302f17467628n, 0x3690dfe44d11d008n,
      0x403605216aed73f0n, 0x49b8f71dcaa49423n, 0, 0),
    Qint.fromLimbs(0x801bbcd4afcacb08n, 0xe23a986bd3e626f0n,
      0x5bdd95c213fb273cn, 0x9e66ef0d411e38d0n, 0, 0),
    Qint.fromLimbs(0x802149b7d51ebefbn, 0x7bdbadbc888aeb29n,
      0x201cf874aa8cafc4n, 0x92f52199af16c4den, 0, 0),
    Qint.fromLimbs(0x8026d6d889ecfd69n, 0xb904bbfb40d3a2b6n,
      0x84a6d5d525029ce2n, 0x32bdce1e8420f0a8n, 0, 0),
    Qint.fromLimbs(0x802c6436d0e04f50n, 0xff8ce94a6797b3cen,
      0x345f82f5b1fae20en, 0x3d0b18c06975c162n, 0, 0),
    Qint.fromLimbs(0x8031f1d2aca39b43n, 0xad9db772901d96b5n,
      0x8f6321e8e84c97d3n, 0x3cc84ae246bf5abbn, 0, 0),
    Qint.fromLimbs(0x80377fac1fe1e56an, 0x61cd0bffd7cfc682n,
      0xc0432e96c959387bn, 0xb9c4ef247a66c427n, 0, 0),
    Qint.fromLimbs(0x803d0dc32d464f85n, 0x43456f71b96affd4n,
      0x34c51656768b5277n, 0xb09b272d97fcc8n, 0, 0),
    Qint.fromLimbs(0x80429c17d77c18edn, 0x49fc841afba9c3c5n,
      0xaedee98517f79365n, 0x836514d2d81fdf14n, 0, 0),
    Qint.fromLimbs(0x80482aaa212e9e95n, 0x86f7b54f6c45c85en,
      0x14747b1b6977fb14n, 0xbec69e11682e0863n, 0, 0),
    Qint.fromLimbs(0x804db97a0d095b0cn, 0x6c9f1f7d1efcfe68n,
      0x6b994b07993e3561n, 0x9e86080e1001781dn, 0, 0),
    Qint.fromLimbs(0x805348879db7e67dn, 0x171eb1ceef1d1f28n,
      0x5629bb4d6d20a74an, 0x7407003ab22ffa82n, 0, 0),
    Qint.fromLimbs(0x8058d7d2d5e5f6b0n, 0x94d589f608ee4aa2n,
      0x2adc0c3f864ba0f5n, 0x9dc70119154b8f9an, 0, 0),
    Qint.fromLimbs(0x805e675bb83f5f0fn, 0x2ed38ab8472b2143n,
      0xc40f99da125c266fn, 0x94d103f4365ed44bn, 0, 0),
    Qint.fromLimbs(0x8063f722477010a1n, 0xb1652de1378af1a0n,
      0x8e5b66f89923f0cen, 0x4c9bb4d5be541cc3n, 0, 0),
    Qint.fromLimbs(0x8069872686241a12n, 0xb4ad9233a0390cacn,
      0x930d2b4079a002bdn, 0x5cf73638639bbbd6n, 0, 0),
    Qint.fromLimbs(0x806f17687707a7afn, 0xe54ec5f966eb1872n,
      0x76754509f037248an, 0xd762ffd79b46d451n, 0, 0),
    Qint.fromLimbs(0x8074a7e81cc7036bn, 0x4d204ecfc11f4aaan,
      0xf02c00376690ea79n, 0x233e0911cc8de5f9n, 0, 0),
    Qint.fromLimbs(0x807a38a57a0e94dcn, 0x9bf3ef4d9be2d1e4n,
      0x6dbfe64309a2b072n, 0x3c5cacc11f785d53n, 0, 0),
    Qint.fromLimbs(0x807fc9a0918ae142n, 0x7068ab2230585d12n,
      0x9fe6067d9e828773n, 0xdc2ac4e4e300cb2cn, 0, 0),
    Qint.fromLimbs(0x80855ad965e88b83n, 0xa0cc0a49c10ea66an,
      0xf0eb8fefacaf32d8n, 0x78899d5679c5b99en, 0, 0),
    Qint.fromLimbs(0x808aec4ff9d45430n, 0x84099bf6830f2767n,
      0x9a875f4408858619n, 0xdfa0d299eae4aa3an, 0, 0),
    Qint.fromLimbs(0x80907e044ffb1984n, 0x3aa8b9cbbc65a8aan,
      0x8b22713e014be438n, 0x47da7d37d3e079f6n, 0, 0),
    Qint.fromLimbs(0x80960ff66b09d765n, 0xf7d88c0928ba3946n,
      0xd1441da0989f9760n, 0xff7e8daa7390655an, 0, 0),
    Qint.fromLimbs(0x809ba2264dada76an, 0x4a8a4f44bb703db6n,
      0x212bb24b9d533796n, 0xfcdbcb683daab7f0n, 0, 0),
    Qint.fromLimbs(0x80a13493fa93c0d4n, 0x6699dc50dd96b773n,
      0x8712128a139dc866n, 0xab9445c9a773244fn, 0, 0),
    Qint.fromLimbs(0x80a6c73f74697897n, 0x6e0472ed4ccfa2dfn,
      0xc2857930dae5bef1n, 0x95df5640f17d2dben, 0, 0),
    Qint.fromLimbs(0x80ac5a28bddc4157n, 0xba2dc7e0c72e51ban,
      0x6765fb22ac558acan, 0x9a33e936c809a0e7n, 0, 0),
    Qint.fromLimbs(0x80b1ed4fd999ab6cn, 0x25335719b6e6fd20n,
      0x1f60261b05f1202n, 0x3c355acba4df4fan, 0, 0),
    Qint.fromLimbs(0x80b780b4ca4f64dfn, 0x534dfa7417846aa4n,
      0x68164a4ae2414ea4n, 0x2c64cb5808ef6fa6n, 0, 0),
    Qint.fromLimbs(0x80bd145792ab3970n, 0xfc41c5c2d5336cccn,
      0x65250abea5b33d49n, 0xad82dbaac7bfa2e3n, 0, 0),
    Qint.fromLimbs(0x80c2a838355b1297n, 0x34dc28baed8f3fden,
      0x533c9eca3a17497dn, 0xa1b8b14b109d4838n, 0, 0),
    Qint.fromLimbs(0x80c83c56b50cf77fn, 0xb880575ea03548c1n,
      0x4704388d9f1b3cd2n, 0x86f4e188e2ca8a59n, 0, 0),
    Qint.fromLimbs(0x80cdd0b3146f0d11n, 0x32c1f98704428c71n,
      0x7e5ed5955b2d4887n, 0x5b7e292a686df542n, 0, 0),
    Qint.fromLimbs(0x80d3654d562f95ecn, 0x890e222a5eb95372n,
      0x1197e58ebf689d43n, 0x3896d92dd4431f8bn, 0, 0),
    Qint.fromLimbs(0x80d8fa257cfcf26en, 0x24628efd9ca9d59an,
      0xc5f4be776ef6a61an, 0x101735de189170ecn, 0, 0),
    Qint.fromLimbs(0x80de8f3b8b85a0afn, 0x3b13310f5ad57fb0n,
      0x9bad68937edd6b38n, 0xeae4250b29447d4bn, 0, 0),
    Qint.fromLimbs(0x80e4248f84783c87n, 0x1a9dfefaeb616563n,
      0x94426c99024f23f0n, 0x235b5252cafbaa02n, 0, 0),
    Qint.fromLimbs(0x80e9ba216a837f8cn, 0x718d1151d109bf97n,
      0x85189bdd7ac4b012n, 0x9bea88f10391b325n, 0, 0),
    Qint.fromLimbs(0x80ef4ff140564116n, 0x996709da2e25f04bn,
      0xe18453f8dafeabf1n, 0xf5867174289d8d94n, 0, 0),
    Qint.fromLimbs(0x80f4e5ff089f763en, 0xe0adc640acaa6b0an,
      0x8b6d28b5eb20d2f2n, 0xb125fb6305bf7e6dn, 0, 0),
    Qint.fromLimbs(0x80fa7c4ac60e31e1n, 0xd4eb5edc6b341283n,
      0x370761b5ce7d7e44n, 0xf1eb5df89b727f7cn, 0, 0),
    Qint.fromLimbs(0x810012d47b51a4a0n, 0x8ccd7223820719e3n,
      0x118525e07f78529cn, 0x97f6dffe47385081n, 0, 0),
    Qint.fromLimbs(0x8105a99c2b191ce1n, 0xf24ebd6eb9ca4292n,
      0x70f4efb7d5c90568n, 0x5301745d3b39c4d0n, 0, 0),
    Qint.fromLimbs(0x810b40a1d81406d4n, 0xcef03ab14a6654fn,
      0xa9c9ffc2ca67ffden, 0xada5b6f36036c85an, 0, 0),
    Qint.fromLimbs(0x8110d7e584f1ec6dn, 0x4bf94297d1519822n,
      0x9ee96b903910b0fn, 0x45fe2b1237a101fcn, 0, 0),
    Qint.fromLimbs(0x81166f673462756dn, 0xd0d8372f966cf15dn,
      0xb70c0ef050a08aa9n, 0xd499953c6b9aa8f0n, 0, 0),
    Qint.fromLimbs(0x811c0726e9156760n, 0xb97931db7b7be2ecn,
      0x135c526104fa1c29n, 0x215ef11d179cc996n, 0, 0),
    Qint.fromLimbs(0x81219f24a5baa59dn, 0x6abd3b0eab9c7047n,
      0xa7712808fe956328n, 0x717f9b1d39438323n, 0, 0),
    Qint.fromLimbs(0x812737606d023148n, 0xdaf888e965081519n,
      0xada38ad7502e18a9n, 0x6ebf0e93981c95f2n, 0, 0),
    Qint.fromLimbs(0x812ccfda419c2956n, 0xdc8046821f46122dn,
      0x8b2f742bd9d4370an, 0x5718a10a231edabfn, 0, 0),
    Qint.fromLimbs(0x813268922638ca8bn, 0x6846ad73a8d9027fn,
      0x1163a8bcf6bffce3n, 0x2e1b37721d94b76n, 0, 0),
    Qint.fromLimbs(0x813801881d886f7bn, 0xe885724f14131286n,
      0x9cea3c3530355654n, 0xf9c7f1fa9145fa7fn, 0, 0),
    Qint.fromLimbs(0x813d9abc2a3b9090n, 0x83768490519df895n,
      0x605362ea89eb07d4n, 0x4794c4e3bcb98244n, 0, 0),
    Qint.fromLimbs(0x8143342e4f02c405n, 0x661b22b45e25de17n,
      0xa82b3121936ae61dn, 0x91fe35aa6124aefbn, 0, 0),
    Qint.fromLimbs(0x8148cdde8e8ebdecn, 0xf11430fef78c6een,
      0x932801def6b0fbn, 0x8aa35adbcc33b28en, 0, 0),
    Qint.fromLimbs(0x814e67cceb90502cn, 0x99775205944eadc4n,
      0x2555ab2151b96f7cn, 0x1ab6ca4ae6eda941n, 0, 0),
    Qint.fromLimbs(0x815401f968b86a87n, 0x7de463a40d18260n,
      0xdc941f1fd7a051c0n, 0xdddfd0f8f59dec56n, 0, 0),
    Qint.fromLimbs(0x81599c6408b81a94n, 0x8f4a0b6748df795fn,
      0x988da3f28bde163dn, 0x951855dd23786b9cn, 0, 0),
    Qint.fromLimbs(0x815f370cce408bc8n, 0xe2404468cfe5ab9fn,
      0x4db5f07dc6319207n, 0x221ce2379e877086n, 0, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The coefficients of a polynomial of degree 18
   * with no constant coefficient, made by Sollya, which approximates
   * `log(1 + z)` for `|z| < 2 ** -13`, those of the greatest degree first, with
   * relative error at most `2 ** -255.0786` and absolute error at most
   * `2 ** -268.1653`. The coefficient of degree 18 has only its first limb not
   * zero, and those of degrees 11 to 17 only their first two (`P_3`).
   */
  static P_3 = Object.freeze([
    Qint.fromLimbs(0xe38e39d490f62b2fn, 0x0n, // degree 18
      0x0n, 0x0n, -5, 1),
    Qint.fromLimbs(0xf0f0f1e1e1d4e1cfn, 0xbbb343000334fd0fn, // degree 17
      0x0n, 0x0n, -5, 0),
    Qint.fromLimbs(0xffffffffffff88b8n, 0xc17633c5a3181e76n, // degree 16
      0x0n, 0x0n, -5, 1),
    Qint.fromLimbs(0x8888888888885088n, 0x8f6a4426b02f93ben, // degree 15
      0x0n, 0x0n, -4, 0),
    Qint.fromLimbs(0x9249249249249249n, 0x24a2676c009fc980n, // degree 14
      0x0n, 0x0n, -4, 1),
    Qint.fromLimbs(0x9d89d89d89d89d89n, 0xd8ab89d5a96621f1n, // degree 13
      0x0n, 0x0n, -4, 0),
    Qint.fromLimbs(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaa815192an, // degree 12
      0x0n, 0x0n, -4, 1),
    Qint.fromLimbs(0xba2e8ba2e8ba2e8bn, 0xa2e8ba2e899ae964n, // degree 11
      0x0n, 0x0n, -4, 0),
    Qint.fromLimbs(0xccccccccccccccccn, 0xcccccccccccccccdn, // degree 10
      0xcc491481418dc51n, 0x1cebff4e21be093en, -4, 1),
    Qint.fromLimbs(0xe38e38e38e38e38en, 0x38e38e38e38e38e3n, // degree 9
      0xba38ce3dcedbed7dn, 0xfa2cc6f77565683fn, -4, 0),
    Qint.fromLimbs(0xffffffffffffffffn, 0xffffffffffffffffn, // degree 8
      0xfffffffc6072860an, 0x786bd58754911c58n, -4, 1),
    Qint.fromLimbs(0x9249249249249249n, 0x2492492492492492n, // degree 7
      0x492492481c930545n, 0xf0298bcd6e1b2310n, -3, 0),
    Qint.fromLimbs(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaaaaaaaaan, // degree 6
      0xaaaaaaaaaaaaaab8n, 0xd8b61a619485f089n, -3, 1),
    Qint.fromLimbs(0xccccccccccccccccn, 0xccccccccccccccccn, // degree 5
      0xccccccccccccccd2n, 0xccc65d183d01d5efn, -3, 0),
    Qint.fromLimbs(0xffffffffffffffffn, 0xffffffffffffffffn, // degree 4
      0xffffffffffffffffn, 0xffffffcdc3a6a23cn, -3, 1),
    Qint.fromLimbs(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaaaaaaaaan, // degree 3
      0xaaaaaaaaaaaaaaaan, 0xaaaaaaa4aab50b70n, -2, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // degree 2
      0x0n, 0xdn, -1, 1),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // degree 1
      0x0n, 0x0n, 0, 0)
  ]);

  /**
   * @type {ReadonlyArray<Qint>} The coefficients of a polynomial of degree 14,
   * made by Sollya, which approximates `exp(z)` for `|z| < 0.00016923`, those
   * of the greatest degree first, with absolute error at most `2 ** -242.181`,
   * so relative error at most `2 ** -242.180` (`Q_3`).
   */
  static Q_3 = Object.freeze([
    Qint.fromLimbs(0xc9cba547af749429n, 0x0n, // degree 14
      0x0n, 0x0n, -37, 0),
    Qint.fromLimbs(0xb092309ec73dd7dbn, 0x0n, // degree 13
      0x0n, 0x0n, -33, 0),
    Qint.fromLimbs(0x8f76c77fc6c4bda8n, 0xcd9aab7578033f6dn, // degree 12
      0x0n, 0x0n, -29, 0),
    Qint.fromLimbs(0xd7322b3faa271c7dn, 0xb3537cbfd60dcb9n, // degree 11
      0x0n, 0x0n, -26, 0),
    Qint.fromLimbs(0x93f27dbbc4fae397n, 0x780b69f6554de3d9n, // degree 10
      0x0n, 0x0n, -22, 0),
    Qint.fromLimbs(0xb8ef1d2ab6399c7dn, 0x560e44741a6a8e66n, // degree 9
      0x0n, 0x0n, -19, 0),
    Qint.fromLimbs(0xd00d00d00d00d00dn, 0xd00d00d00d00cfn, // degree 8
      0x0n, 0x0n, -16, 0),
    Qint.fromLimbs(0xd00d00d00d00d00dn, 0xd00d00d00d00cen, // degree 7
      0xca5a80878f19216bn, 0xd236a7fa15252936n, -13, 0),
    Qint.fromLimbs(0xb60b60b60b60b60bn, 0x60b60b60b60b60b6n, // degree 6
      0xb60b60be6ac2e60n, 0x800a9987617257e3n, -10, 0),
    Qint.fromLimbs(0x8888888888888888n, 0x8888888888888888n, // degree 5
      0x888888890ac16c5an, 0xf78e687c535a714n, -7, 0),
    Qint.fromLimbs(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaaaaaaaaan, // degree 4
      0xaaaaaaaaaaaaaaaan, 0x6b3ad4c251cd03d5n, -5, 0),
    Qint.fromLimbs(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaaaaaaaaan, // degree 3
      0xaaaaaaaaaaaaaaaan, 0x4df8c3de374c499en, -3, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // degree 2
      0x0n, 0x1446e270n, -1, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // degree 1
      0x0n, 0x262ce809n, 0, 0),
    Qint.fromLimbs(0x8000000000000000n, 0x0n, // degree 0
      0x0n, 0x0n, 0, 0)
  ]);

  /**
   * Makes a value from its four limbs.
   *
   * @param {bigint} hh The first (highest) limb of the significand.
   * @param {bigint} hl The second limb.
   * @param {bigint} lh The third limb.
   * @param {bigint} ll The fourth (lowest) limb.
   * @param {number} ex The exponent.
   * @param {number} sgn The sign: `0` for positive, `1` for negative.
   * @returns {Qint} The value.
   */
  static fromLimbs(hh, hl, lh, ll, ex, sgn) {
    return new Qint((hh << 64n) | hl, (lh << 64n) | ll, ex, sgn);
  }

  /**
   * Converts a `number` which is not zero, exactly, its low 192 bits being
   * `0`: `qint_fromd()`.
   *
   * @param {number} x The number, finite and not zero.
   * @returns {Qint} The value.
   */
  static fromNumber(x) {
    const bits = FloatBits.bits(x);
    const e    = Number((bits >> 52n) & 0x7ffn);
    const m    = (bits & 0xf_ffff_ffff_ffffn)
      + ((e !== 0) ? 0x10_0000_0000_0000n : 0n);

    // `|x| = 2 ** (e - 1023 - 52) * m`.
    const t = FloatBits.leadingZeros64(m);

    return new Qint(
      ((m << BigInt(t)) & Qint.#M64) << 64n, 0n,
      e - 0x3ff - ((t > 11) ? (t - 12) : 0),
      (x < 0) ? 1 : 0);
  }

  /**
   * Compares the magnitudes of two values, by their exponents and then
   * their significands: `cmp_qint()`.
   *
   * @param {Qint} a The one value.
   * @param {Qint} b The other value.
   * @returns {number} `-1`, `0`, or `1`.
   */
  static #compareAbs(a, b) {
    if (a.#ex !== b.#ex) {
      return (a.#ex > b.#ex) ? 1 : -1;
    } else if (a.#rh !== b.#rh) {
      return (a.#rh > b.#rh) ? 1 : -1;
    } else if (a.#rl !== b.#rl) {
      return (a.#rl > b.#rl) ? 1 : -1;
    }

    return 0;
  }

  /**
   * Compares the magnitudes of two values, by their exponents and high 128
   * bits only: `cmp_qint_22()`.
   *
   * @param {Qint} a The one value.
   * @param {Qint} b The other value.
   * @returns {number} `-1`, `0`, or `1`.
   */
  static #compareAbs22(a, b) {
    if (a.#ex !== b.#ex) {
      return (a.#ex > b.#ex) ? 1 : -1;
    } else if (a.#rh !== b.#rh) {
      return (a.#rh > b.#rh) ? 1 : -1;
    }

    return 0;
  }

  /**
   * Counts the leading zero bits of a 128-bit unsigned integer which is not
   * zero.
   *
   * @param {bigint} u The integer.
   * @returns {number} The count.
   */
  static #leadingZeros128(u) {
    const high = u >> 64n;

    return (high !== 0n)
      ? FloatBits.leadingZeros64(high)
      : 64 + FloatBits.leadingZeros64(u & Qint.#M64);
  }

  /**
   * Counts the leading zero bits of a 256-bit unsigned integer which is not
   * zero, given as its two halves.
   *
   * @param {bigint} high The high 128 bits.
   * @param {bigint} low The low 128 bits.
   * @returns {number} The count.
   */
  static #leadingZeros256(high, low) {
    return (high !== 0n)
      ? Qint.#leadingZeros128(high)
      : 128 + Qint.#leadingZeros128(low);
  }

  /**
   * Normalizes a product's significand, given as its high 128 bits and the
   * 128 bits below them, so that its top bit is set (a shift of at most one
   * bit), and makes the product.
   *
   * @param {bigint} t6 The high 128 bits, with the top bit or the one below
   *   it set.
   * @param {bigint} t5 The low 128 bits.
   * @param {Qint} a The one factor.
   * @param {Qint} b The other factor.
   * @returns {Qint} The product.
   */
  static #normalizedProduct(t6, t5, a, b) {
    const M128 = Qint.#M128;
    const ex   = ((t6 >> 127n) === 0n) ? 1 : 0;
    const sgn  = a.#sgn ^ b.#sgn;

    if (ex !== 0) {
      // Any error is doubled.
      return new Qint(
        ((t6 << 1n) | (t5 >> 127n)) & M128, (t5 << 1n) & M128,
        a.#ex + b.#ex, sgn);
    }

    return new Qint(t6, t5, a.#ex + b.#ex + 1, sgn);
  }

  /**
   * Finishes a product as CORE-MATH's `mul_qint*()` do, from the sums of its
   * terms by "degree": the significand is `t6` (128 bits) and the low 64
   * bits each of `t5` and `t4`.
   *
   * @param {bigint} r33 The term of "degree" 6, the product of the high
   *   limbs.
   * @param {bigint} t5 The sum of the terms of "degree" 3 to 5, from the
   *   high half of `t4` up, less its carry.
   * @param {bigint} t4 The sum of the terms of "degree" 3 and 4, less its
   *   carry.
   * @param {bigint} c5 The carry out of `t5`.
   * @param {bigint} c4 The carry out of `t4`.
   * @param {Qint} a The one factor.
   * @param {Qint} b The other factor.
   * @returns {Qint} The product.
   */
  static #productOf(r33, t5, t4, c5, c4, a, b) {
    const M128 = Qint.#M128;
    const low5 = t5 & M128;

    // No carry out of 256 bits can happen, since the whole product of the
    // significands is less than `2 ** 512`.
    const t6 = (r33 + ((c5 << 64n) | (low5 >> 64n)) + c4) & M128;

    return Qint.#normalizedProduct(
      t6, ((low5 << 64n) | (t4 & Qint.#M64)) & M128, a, b);
  }

  /**
   * Subtracts one 256-bit unsigned integer from another, modulo `2n ** 256n`,
   * each given as two 128-bit halves.
   *
   * @param {bigint} ah The high half of the one.
   * @param {bigint} al The low half of the one.
   * @param {bigint} bh The high half of the other.
   * @param {bigint} bl The low half of the other.
   * @returns {[bigint, bigint]} The high and low halves of the difference.
   */
  static #subtract256(ah, al, bh, bl) {
    const M128 = Qint.#M128;
    const cl   = (al - bl) & M128;
    let   ch   = (ah - bh) & M128;

    if (cl > al) {
      // A borrow.
      ch = (ch - 1n) & M128;
    }

    return [ch, cl];
  }


  static {
    Object.freeze(this);
  }
}
