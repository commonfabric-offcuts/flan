import { FlanInternalError } from '@this/error';

import { Dint } from '#p/Dint';
import { FloatBits } from '#p/FloatBits';
import { PowFastPath } from '#p/PowFastPath';
import { Qint } from '#p/Qint';

/**
 * The power of two binary64 `number`s, correctly rounded: `x ** y` is the
 * exact value of `x` to the power `y`, rounded to the nearest `number`, ties
 * to even, as IEEE 754 recommends for its `pow`, with overflow to an
 * infinity and gradual underflow by the same rule. Its special cases (a
 * `nan`, a zero, or an infinity as either operand, and a negative base to a
 * power which is not an integer) are exactly those of ECMA-262's
 * `Number::exponentiate`, three of which differ from IEEE 754's `pow`:
 * `1.0 ** nan`, and `1.0` or `-1.0` to an infinite power, are each `nan`.
 *
 * Based on CORE-MATH's correctly rounded `pow` for binary64, `cr_pow()`, in
 * `src/binary64/pow/` (`pow.c`, `pow.h`, `dint.h`, and `qint.h`) of
 * <https://gitlab.inria.fr/core-math/core-math> at commit
 * `2ce8a3cef5a8403648c8651010e3e2d6927fc8e9` (2026-12-20), by Tom Hubrecht and
 * Paul Zimmermann, copyright CERN and Inria, MIT license (see this package's
 * `README.md`); the algorithm, and the proof that it rounds correctly, are
 * Hubrecht, Jeannerod, and Zimmermann's "Towards a correctly-rounded and fast
 * power function in binary64 arithmetic" (ARITH 2023). It is ported
 * faithfully, keeping its structure, its tables, and its error bounds, in
 * three phases, each tried where the one before cannot decide the rounding:
 * in pairs of `number`s ({@link PowFastPath}), in 128-bit significands
 * ({@link Dint}), with a detection of the powers which are exact or exactly
 * halfway between two `number`s, and in 256-bit significands ({@link Qint}).
 * What is adapted to ECMAScript:
 *
 * * The special cases are ECMA-262's, decided before the port's code, which
 *   then sees only a finite base and a finite exponent, neither zero.
 * * Only rounding to nearest exists, and there are no floating-point flags
 *   and no `errno`, so the port keeps only what rounding to nearest does,
 *   and decides whether a power is exact only after the first phase, as
 *   CORE-MATH does where it reports neither inexact results nor underflow.
 * * ECMAScript has no fused multiply-add, so each of CORE-MATH's `fma()`s is
 *   `FloatFma`'s emulation, or, where the operation is exact by
 *   construction, a shorter form which is exact too: either gives exactly
 *   what the operation gives, so that every intermediate value is
 *   CORE-MATH's, and the bounds of the proof hold as they are.
 * * C's 64-bit and 128-bit unsigned integers are `bigint`s, reduced wherever
 *   C's arithmetic wraps.
 */
export class FloatPow {
  //
  // Static members
  //

  /** @type {bigint} The mask of 64 bits. */
  static #M64 = (1n << 64n) - 1n;

  /** @type {bigint} The mask of 128 bits. */
  static #M128 = (1n << 128n) - 1n;

  /** @type {number} `2 ** 53`. */
  static #TWO_53 = 0x20_0000_0000_0000;

  /**
   * @type {ReadonlyArray<bigint>} For `1 <= y <= 33`, the greatest odd `m`
   * such that `m ** y` fits in 53 bits (`xmax`).
   */
  static #XMAX = Object.freeze([
    0n, 0xffff_ffff_ffff_ffffn,
    94906265n, 208063n, 9741n, 1551n, 455n, 189n, 97n,
    59n, 39n, 27n, 21n, 15n, 13n, 11n, 9n, 7n, 7n, 5n, 5n,
    5n, 5n, 4n, 3n, 3n, 3n, 3n, 3n, 3n, 3n, 3n, 3n, 3n
  ]);

  /**
   * Computes `x ** y`, correctly rounded (see the class).
   *
   * @param {number} x The base.
   * @param {number} y The exponent.
   * @returns {number} The power.
   */
  static pow(x, y) {
    // The special cases of ECMA-262's `Number::exponentiate`, in its order.
    if (Number.isNaN(y)) {
      return NaN;
    } else if (y === 0) {
      return 1;
    } else if (Number.isNaN(x)) {
      return NaN;
    } else if (x === Infinity) {
      return (y > 0) ? Infinity : 0;
    } else if (x === -Infinity) {
      if (y > 0) {
        return FloatPow.#isOddInteger(y) ? -Infinity : Infinity;
      }

      return FloatPow.#isOddInteger(y) ? -0 : 0;
    } else if (Object.is(x, 0)) {
      return (y > 0) ? 0 : Infinity;
    } else if (Object.is(x, -0)) {
      if (y > 0) {
        return FloatPow.#isOddInteger(y) ? -0 : 0;
      }

      return FloatPow.#isOddInteger(y) ? -Infinity : Infinity;
    } else if ((y === Infinity) || (y === -Infinity)) {
      const absX = Math.abs(x);

      if (absX === 1) {
        return NaN;
      }

      return ((absX > 1) === (y > 0)) ? Infinity : 0;
    } else if ((x < 0) && !Number.isInteger(y)) {
      return NaN;
    }

    return FloatPow.#crPow(x, y);
  }

  /**
   * Computes a correctly rounded power of a finite base and a finite
   * exponent, neither zero, where the base is negative only if the exponent
   * is an integer: `cr_pow()`, from the point where it has decided the
   * special cases.
   *
   * @param {number} x The base.
   * @param {number} y The exponent.
   * @returns {number} The power.
   */
  static #crPow(x, y) {
    const x0 = x;
    let   s  = 1.0;

    if (x < 0) {
      // `y` is an integer here, and the sign is its parity's.
      const odd = (Math.abs(y) < FloatPow.#TWO_53) && ((y % 2) !== 0);

      s = odd ? -1.0 : 1.0;
      x = -x;
    }

    // The first phase.
    const fast = PowFastPath.powElseNull(x, y, s);

    if (fast !== null) {
      return fast;
    }

    const exact = FloatPow.#isExact(x, y);

    // The easy cases.
    if (y === 1.0) {
      return s * x;
    } else if (y === 2.0) {
      return x * x;
    } else if (y === 0.5) {
      return Math.sqrt(x);
    }

    // The second phase: `R = |x| ** y`, with relative error less than
    // `2 ** -113.17`, so at most 29126 units in the last place of its 128
    // bits.
    const bigX = Dint.fromNumber(x);
    const bigY = Dint.fromNumber(y);

    // The relative error of `log2()` is less than `2 ** -122.88`, and with
    // that of `mul21()`, that of `y * log(x)` is less than `2 ** -122.72`.
    let bigR = FloatPow.#log2(bigX).mul21(bigY);

    // The relative error of `exp2()` is less than `2 ** -121.70`.
    bigR = FloatPow.#exp2(bigR);

    // The rounding test, with `2 ** bigR.ex <= R < 2 ** (bigR.ex + 1)`.
    if (bigR.ex < -1075) {
      // Underflow.
      return 0.5 * (s * FloatBits.pow2(-1074));
    }

    const M64 = FloatPow.#M64;
    let   rd;

    if (bigR.ex < -1022) {
      // Subnormal: the significand is to be shifted right by `ex` bits, from
      // 1 to 53, so the bits after the round bit gain `ex` bits, and the bound
      // of the normal case below, 28, becomes 14.
      const ex = -(1022 + bigR.ex);
      const m  = ((bigR.lo >> BigInt(10 + ex)) | (bigR.hi << BigInt(54 - ex)))
        & M64;

      rd = ((m + 14n) & M64) > 28n;
    } else {
      // The 64 bits after the round bit, which are at most `28 * 2 ** 10`
      // units in the last place from a boundary of rounding (`ERR_BND_2`,
      // `floor(29126 / 2 ** 10)`) only if their value is less than 28 from
      // `0` modulo `2 ** 64`.
      const lo = ((bigR.lo >> 10n) | (bigR.hi << 54n)) & M64;

      rd = ((lo + 28n) & M64) > 56n;
    }

    bigR = new Dint(bigR.hi, bigR.lo, bigR.ex, (s === -1.0) ? 1 : 0);

    if (rd) {
      return bigR.toNumber();
    }

    // The powers which are exact, or halfway between two `number`s.
    const exactPow = FloatPow.#exactPowElseNull(x0, y, bigR, exact);

    if (exactPow !== null) {
      return exactPow;
    }

    // The third phase, for the cases hard to round.
    const qX = Qint.fromNumber(x);
    const qY = Qint.fromNumber(y);

    // The relative error of `log3()` is less than `2 ** -250.74`, and with
    // that of `mul41()`, that of `y * log(x)` is less than `2 ** -250.59`.
    const qR = FloatPow.#log3(qX).mul41(qY);

    if (qR.ex >= 10) {
      // `|qR| >= 1024`: underflow or overflow.
      return (qR.sgn === 0)
        ? (FloatBits.pow2(1023) + FloatBits.pow2(1023))
        : (FloatBits.pow2(-1074) * 0.5);
    }

    // The relative error of `exp3()` is less than `2 ** -241.10`, and of the
    // power, `2 ** -240.07`, so at most 62433 units in the last place of its
    // 256 bits.
    let qZ = FloatPow.#exp3(qR);

    // The rounding test, with `60 = floor(62433 / 2 ** 10)` (`ERR_BND_3`).
    const r1 = ((qZ.hh << 54n) | (qZ.hl >> 10n)) & M64;
    const r2 = ((qZ.hl << 54n) | (qZ.lh >> 10n)) & M64;
    const r3 = ((qZ.lh << 54n) | (qZ.ll >> 10n)) & M64;

    if (!(((r1 === 0n) && (r2 === 0n) && (r3 <= 60n))
        || ((r1 === M64) && (r2 === M64) && (((r3 + 120n) & M64) <= 60n)))) {
      qZ = new Qint(
        qZ.rh, qZ.rl & (FloatPow.#M128 ^ 0x3ffn), qZ.ex,
        (s === -1.0) ? 1 : 0);

      return qZ.toNumber();
    }

    // A power very near `1.0`: for `|qR| < 2 ** -55`,
    // `1 - 2 ** -54 < exp(qR) < 1 + 2 ** -53`, so it rounds to `1.0` or to
    // the `number` on either side of it.
    if (qR.ex < -56) {
      return (qR.sgn === 0)
        ? (1.0 + FloatBits.pow2(-100))
        : (1.0 - FloatBits.pow2(-100));
    }

    throw FlanInternalError.unexpectedState(
      `power not decided by its third phase: ${x0} ** ${y}`);
  }

  /**
   * Computes a power exactly, where it is exact or halfway between two
   * `number`s, given an approximation of it with relative error less than
   * `2 ** -117`: `exact_pow()`, the algorithm `detectRoundingBoundaryCase`
   * of Lauter and Lefèvre's "An efficient rounding boundary test for
   * `pow(x, y)` in double precision" (IEEE Transactions on Computers 58(2),
   * 2009). Such a power is one of these: `y` an integer from 2 to 34; or `x`
   * a power of two times an odd integer, and `y` an odd integer from 3 to 34
   * divided by `2 ** -F`, for `F` from -5 to -1.
   *
   * @param {number} x The base, with its sign.
   * @param {number} y The exponent.
   * @param {Dint} z The approximation, with the power's sign.
   * @param {boolean} exact Whether the power is exact.
   * @returns {?number} The power, if it is exact or halfway between two
   *   `number`s, or `null` if not.
   */
  static #exactPowElseNull(x, y, z, exact) {
    const s = (z.sgn !== 0) ? -1 : 1;

    // `x = 2 ** e * m`, with `m` odd.
    const [e, m] = FloatPow.#extract(x);

    if (m === 1n) {
      // `x` is a power of two.
      const g = e * y;

      if (!Number.isInteger(g)) {
        return null;
      } else if (g <= -1075) {
        // Underflow.
        return s * FloatBits.pow2(-1074) * 0.5;
      } else if (g >= 1024) {
        // Overflow.
        return (s * FloatBits.pow2(1023)) + (s * FloatBits.pow2(1023));
      }

      return FloatPow.#pow2((z.sgn !== 0) ? -1.0 : 1.0, g);
    }

    if ((y < 0.0) || (y > 34.0)) {
      return null;
    }

    // `y = 2 ** f * n`, with `n` odd.
    const [f, n] = FloatPow.#extract(y);

    // Since `y <= 34`, if `f >= 0`, then `2 ** f * n <= 34`.
    if ((n > 34n) || (f < -5)) {
      return null;
    }

    if (f < 0) {
      // The second kind: `e` must be divisible by `2 ** -f`.
      if ((BigInt(e) & ((1n << BigInt(-f)) - 1n)) !== 0n) {
        return null;
      }

      // `g = e * y`.
      const g = (e >> -f) * Number(n);

      // `z`, rounded to 54 bits, is `k * 2 ** bigG` (`round_54()`): this
      // takes a shortcut, as only a significand which ends in all ones or all
      // zeros is to be considered.
      const bigG = z.ex - 53;
      const k    = (z.hi >> 10n) + ((z.hi >> 9n) & 1n);

      if (!exact) {
        // If `|2 ** bigG * k - z| >= 2 ** -116 * z`, the power is not of this
        // kind.
        const cnt = FloatBits.leadingZeros64(k);
        let   d   = new Dint(
          (k << BigInt(cnt)) & FloatPow.#M64, 0n, bigG + 63 - cnt,
          1 - z.sgn);

        // Exact, by Sterbenz's lemma.
        d = z.add(d);

        // Times `2 ** 116`.
        d = new Dint(d.hi, d.lo, d.ex + 116, d.sgn);

        if (d.compareAbs(z) >= 0) {
          return null;
        }
      }

      if (bigG > g) {
        return null;
      }

      // Whether `k` is an odd number times `2 ** (g - bigG)`, which reduces a
      // `k` which is a multiple of a power of two to `2 ** X * r`, with `r`
      // odd.
      const shift = BigInt(g - bigG);

      if ((k & ~(~1n << shift)) === (1n << shift)) {
        return FloatPow.#pow2(Number((k >> shift) * BigInt(s)), g);
      }

      return null;
    }

    // The first kind: `y` is an integer. There is no overflow in `n << f`,
    // since `2 ** f * n <= 34`. `k = m ** t` should fit in 54 bits, computed
    // by squaring, with the invariant `k * m ** t`.
    let t     = n << BigInt(f);
    let k     = 1n;
    let power = m;

    while (t !== 0n) {
      if ((t & 1n) !== 0n) {
        k *= power;

        if (k >= (1n << 63n)) {
          return null;
        }
      }

      t >>= 1n;

      if (t !== 0n) {
        power *= power;

        if (power >= (1n << 64n)) {
          return null;
        }
      }
    }

    if ((k >> 54n) !== 0n) {
      return null;
    }

    return FloatPow.#pow2(Number(k * BigInt(s)), e * Number(n << BigInt(f)));
  }

  /**
   * Computes an approximation of `exp(x)`, for `|x| < 744.45`, with relative
   * error less than `2 ** -121.70`: `exp_2()`. Where `|x| >= 2 ** 10`, the
   * result's exponent is that of an underflow or overflow.
   *
   * @param {Dint} x The argument.
   * @returns {Dint} The approximation.
   */
  static #exp2(x) {
    if (x.ex >= 10) {
      // Underflow or overflow.
      return new Dint(x.hi, x.lo, (x.sgn === 1) ? -1076 : 1025, 0);
    }

    // Need not be accurate, since it is used only to round
    // `x * 2 ** 12 / log(2)` to the nearest integer `k`.
    const bigK = x.mul11(Dint.LOG2_INV);

    // Rounded toward zero, exactly; `|k| <= 4399162`.
    const k = bigK.toInteger();

    // Must be accurate, so as to compute `x - k * log(2) / 2 ** 12` to full
    // accuracy.
    const kLog2 = Dint.LOG2.mulInt(k);

    // Exact, by Sterbenz's lemma: `|y| < 0.00016923`.
    const y = x.add(new Dint(kLog2.hi, kLog2.lo, kLog2.ex - 12, 1 - kLog2.sgn));

    const bigM = k >> 12;
    const i2   = (k >> 6) & 0x3f;
    const i1   = k & 0x3f;

    // The relative error of `q2()` is less than `2 ** -122.29`, and each
    // product's is at most 6 units in the last place, besides the table's
    // `2 ** -128`.
    let r = FloatPow.#q2(y);

    r = Dint.T1_2[i2].mul(r);
    r = Dint.T2_2[i1].mul(r);

    return new Dint(r.hi, r.lo, r.ex + bigM, r.sgn);
  }

  /**
   * Computes an approximation of `exp(x)`, for `|x| < 1024`, with relative
   * error less than `2 ** -241.10`: `exp_3()`.
   *
   * @param {Qint} x The argument.
   * @returns {Qint} The approximation.
   */
  static #exp3(x) {
    // Need not be accurate, since it is used only to round
    // `x * 2 ** 12 / log(2)` to the nearest integer `k`.
    const bigK = x.mul11(Qint.LOG2_INV);

    // Rounded toward zero, exactly; `|k| <= 4399162`.
    const k = bigK.toInteger();

    // Must be accurate, so as to compute `x - k * log(2) / 2 ** 12` to full
    // accuracy.
    const kLog2 = Qint.LOG2.mulInt(k);

    // Exact, by Sterbenz's lemma: `|y| < 0.00016923`.
    const y = x.add(new Qint(kLog2.rh, kLog2.rl, kLog2.ex - 12, 1 - kLog2.sgn));

    const bigM = k >> 12;
    const i2   = (k >> 6) & 0x3f;
    const i1   = k & 0x3f;

    // The relative error of `q3()` is less than `2 ** -241.11`, and each
    // product's is at most 14 units in the last place, besides the table's
    // `2 ** -256`.
    let r = FloatPow.#q3(y);

    r = Qint.T1_3[i2].mul(r);
    r = Qint.T2_3[i1].mul(r);

    return new Qint(r.rh, r.rl, r.ex + bigM, r.sgn);
  }

  /**
   * Splits a finite `number` which is not zero into an odd integer and a
   * power of two: `extract()`.
   *
   * @param {number} x The number.
   * @returns {[number, bigint]} The exponent `e` and the odd integer `m`,
   *   such that `|x| = 2 ** e * m`.
   */
  static #extract(x) {
    const bits     = FloatBits.bits(x);
    const exponent = Number((bits >> 52n) & 0x7ffn);
    let   m        = (bits & 0xf_ffff_ffff_ffffn)
      + ((exponent !== 0) ? 0x10_0000_0000_0000n : 0n);
    const t        = FloatBits.trailingZeros64(m);

    m >>= BigInt(t);

    return [exponent + t - (0x433 - ((exponent === 0) ? 1 : 0)), m];
  }

  /**
   * Indicates whether a power is exactly a `number`: `is_exact()`. Every
   * such power is one of these: `|x| = 1`; `y` an integer from 0 to 33;
   * `y < 0`, and `x = 1` or `x = 2 ** e` with `|y| = n * 2 ** -k` and `2 ** k`
   * dividing `e`; or `y > 0` and `y = n * 2 ** f` with `-5 <= f <= -1` and
   * `1 <= n <= 33`. In all of these but the first, the low 42 bits of `y`'s
   * encoding are zero.
   *
   * @param {number} x The base, positive.
   * @param {number} y The exponent.
   * @returns {boolean} Whether the power is exact.
   */
  static #isExact(x, y) {
    const yLow42 = (FloatBits.low(y) !== 0)
      || ((FloatBits.high(y) & 0x3ff) !== 0);

    if (x === 1.0) {
      return true;
    } else if (yLow42) {
      return false;
    }

    // `|x| = m * 2 ** e`, with `m` odd.
    let [m, e] = FloatPow.#oddTimesPow2(x);

    if ((y >= 0) && Number.isInteger(y)) {
      // `x ** y` is exact where `y` is 0 or 1; where `m` is 1 and
      // `-1074 <= e * y < 1024`; or where `x` is not a power of two,
      // `2 <= y <= 33`, and `m ** y` fits in 53 bits.
      if ((y === 0) || (y === 1)) {
        return true;
      } else if (m === 1n) {
        return (y <= 1074) && (-1074 <= (y * e)) && ((y * e) < 1024);
      } else if ((y < 0) || (33 < y)) {
        return false;
      } else if (m > FloatPow.#XMAX[y]) {
        return false;
      }

      // `|x ** y| = m ** y * 2 ** (e * y)`, and
      // `2 ** (t - 1) <= m ** y < 2 ** t`.
      const my = m ** BigInt(y);
      const t  = 64 - FloatBits.leadingZeros64(my);
      const ez = (e * y) + t;

      if ((ez <= -1074) || (1024 < ez)) {
        return false;
      }

      // Since `m` is odd, `x ** y` is an odd multiple of `2 ** (e * y)`.
      return (e * y) >= -1074;
    }

    // `|y| = n * 2 ** f`, with `n` odd.
    const [n, yExponent] = FloatPow.#oddTimesPow2(y);
    let   f              = yExponent;

    if (y < 0) {
      // `y` is negative: the only exact `x ** y` is where `x = 2 ** e` and
      // `n * e * 2 ** f` is an integer.
      if (m !== 1n) {
        return false;
      }

      // `e` is not 0, since `x` is not 1.
      let ez;

      if (f >= 0) {
        // If `f >= 12`, since `n * e` is not 0, `(n * e) << f` cannot be in
        // `[-1074, 1024)`. As in CORE-MATH, the product is taken modulo
        // `2 ** 64`.
        ez = (f < 12)
          ? BigInt.asIntN(64, (-n * BigInt(e)) << BigInt(f))
          : 1024n;
      } else {
        // `2 ** -f` must divide `e`.
        if (-f > FloatBits.trailingZeros64(BigInt(Math.abs(e)))) {
          return false;
        }

        ez = BigInt.asIntN(64, BigInt(-e >> -f) * n);
      }

      return (-1074n <= ez) && (ez < 1024n);
    }

    // `y > 0`, not an integer: `y = n * 2 ** f` with `n` odd and `f < 0`.
    // Since `x ** (n * 2 ** f) = (x ** (2 ** f)) ** n`, and `n` is odd, `x`
    // must be an exact `(2 ** -f)`th power, so a square, so that `m` is a
    // square and `e` is even.
    while (f !== 0) {
      f++;

      if ((e & 1) !== 0) {
        return false;
      }

      e /= 2;

      const dm   = Number(m);
      const root = Math.round(Math.sqrt(dm));

      if ((root * root) !== dm) {
        return false;
      }

      // Still odd, as the square root of an odd number.
      m = BigInt(root);
    }

    // Now `|x ** y| = (m * 2 ** e) ** n`, with `m` and `n` odd; for
    // `33 < n`, it cannot be exact, unless `m` is 1.
    if (m > 1n) {
      if ((33n < n) || (m > FloatPow.#XMAX[Number(n)])) {
        return false;
      }
    }

    // `|x ** y| = m ** n * 2 ** (e * n)`, an odd multiple of `2 ** (e * n)`,
    // and `2 ** (t - 1) <= m ** n < 2 ** t`.
    const my = m ** n;
    const t  = 64 - FloatBits.leadingZeros64(my);
    const en = e * Number(n);

    return (-1074 <= en) && ((en + t) <= 1024);
  }

  /**
   * Indicates whether a `number` is an odd integer.
   *
   * @param {number} y The number.
   * @returns {boolean} Whether it is.
   */
  static #isOddInteger(y) {
    return Number.isInteger(y) && ((y % 2) !== 0);
  }

  /**
   * Computes an approximation of `log(x)`, with relative error less than
   * `2 ** -122.88`: `log_2()`.
   *
   * @param {Dint} x The argument, positive, its low 64 bits `0`.
   * @returns {Dint} The approximation.
   */
  static #log2(x) {
    // `x = 2 ** (E - 63) * hi`; `i = floor(x * 2 ** 7)`, the first index.
    let bigE = x.ex;
    let i;

    if (x.hi > 0xb504_f333_f9de_6484n) {
      // `hi / 2 ** 63 > sqrt(2)`: the `+ 1` of the shift is for `x / 2`.
      bigE++;
      i = Number(x.hi >> (63n + 1n - 7n));
    } else {
      i = Number(x.hi >> (63n - 7n));
    }

    // Now `90 <= i <= 181`, and `sqrt(2) / 2 < x < sqrt(2)`.
    const xr = new Dint(x.hi, x.lo, x.ex - bigE, x.sgn);

    // Exact, its low 64 bits `0`: `0.9921875 <= z <= 1.0078125`.
    let z = xr.mul11(Dint.INVERSE_2_1[i - 90]);

    // `j = floor(x * 2 ** 13)`, the second index.
    const j = Number(z.hi >> BigInt(63 - 13 - z.ex));

    // Exact: `0.9998779296875 <= z <= 1.0001220703125`.
    z = z.mul11(Dint.INVERSE_2_2[j - 8128]);

    // Subtracts 1, exactly since `1 / 2 < z < 2`, and `z - 1` fits in 64
    // bits: now `|z| <= 2 ** -13`.
    z = Dint.M_ONE.add(z);

    // `E * log(2)`, with error less than 1 unit in the last place.
    let r = Dint.LOG2.mulInt(bigE);

    // Relative error less than `2 ** -124.82`, absolute error less than
    // `2 ** -137.95`, and `|p| < 0.0001221`.
    let p = FloatPow.#p2(z);

    p = Dint.LOG_INV_2_2[j - 8128].add(p);
    p = Dint.LOG_INV_2_1[i - 90].add(p);
    r = p.add(r);

    return r;
  }

  /**
   * Computes an approximation of `log(x)`, with relative error less than
   * `2 ** -250.74`: `log_3()`.
   *
   * @param {Qint} x The argument, positive, its low 192 bits `0`.
   * @returns {Qint} The approximation.
   */
  static #log3(x) {
    // `x = 2 ** (E - 63) * hh`; `i`, the first index, is the top 8 bits.
    let bigE = x.ex;
    let i;

    if (x.hh > 0xb504_f333_f9de_6484n) {
      // `hh / 2 ** 63 > sqrt(2)`: the `+ 1` of the shift is for `x / 2`.
      bigE++;
      i = Number(x.hh >> (63n + 1n - 7n));
    } else {
      i = Number(x.hh >> (63n - 7n));
    }

    // Now `90 <= i <= 181`, and `sqrt(2) / 2 < x < sqrt(2)`.
    const xr = new Qint(x.rh, x.rl, x.ex - bigE, x.sgn);

    // Exact: `0.9921875 <= z <= 1.0078125`.
    let z = xr.mul(Qint.INVERSE_3_1[i - 90]);

    // `j = floor(x * 2 ** 13)`, the second index.
    const j = Number(z.hh >> BigInt(63 - 13 - z.ex));

    // Exact: `0.9998779296875 <= z <= 1.0001220703125`.
    z = z.mul(Qint.INVERSE_3_2[j - 8128]);

    // Subtracts 1, exactly: now `|z| <= 2 ** -13`, and fits in 64 bits.
    z = Qint.M_ONE.add(z);

    // `E * log(2)`, with error at most 2 units in the last place.
    let r = Qint.LOG2.mulInt(bigE);

    // Relative error less than `2 ** -252.66`, and `|p| < 0.0001221`. The
    // terms are summed from the smallest, so as to keep the rounding error
    // least.
    let p = FloatPow.#p3(z);

    p = Qint.LOG_INV_3_2[j - 8128].add(p);
    p = Qint.LOG_INV_3_1[i - 90].add(p);
    r = p.add(r);

    return r;
  }

  /**
   * Splits a finite `number` which is not zero into an odd integer and a
   * power of two, as `is_exact()` does.
   *
   * @param {number} x The number.
   * @returns {[bigint, number]} The odd integer `m` and the exponent `e`,
   *   such that `|x| = m * 2 ** e`.
   */
  static #oddTimesPow2(x) {
    const bits     = FloatBits.bits(x);
    const exponent = Number((bits >> 52n) & 0x7ffn);
    let   m        = bits & 0xf_ffff_ffff_ffffn;
    let   e        = exponent - 0x433;

    if (e >= -1074) {
      m |= 0x10_0000_0000_0000n;
    } else {
      // A subnormal number.
      e++;
    }

    const t = FloatBits.trailingZeros64(m);

    return [m >> BigInt(t), e + t];
  }

  /**
   * Computes an approximation of `log(1 + z)`, for `|z| <= 2 ** -13` whose
   * low 64 bits are `0`, with relative error less than `2 ** -124.82` and
   * absolute error less than `2 ** -137.95`: `p_2()`. Its coefficients of
   * degrees 6 to 9 have 64 bits only.
   *
   * @param {Dint} z The argument.
   * @returns {Dint} The approximation.
   */
  static #p2(z) {
    const P = Dint.P_2;
    let   r = z.mul11(P[0]);

    r = P[1].add11(r);
    r = z.mul11(r);
    r = P[2].add11(r);
    r = z.mul11(r);
    r = P[3].add11(r);
    r = z.mul11(r);
    r = P[4].add(r);
    r = r.mul21(z);
    r = P[5].add(r);
    r = r.mul21(z);
    r = P[6].add(r);
    r = r.mul21(z);
    r = P[7].add(r);
    r = r.mul21(z);
    r = P[8].add(r);

    // The polynomial has no constant coefficient.
    return r.mul21(z);
  }

  /**
   * Computes an approximation of `log(1 + z)`, for `|z| <= 2 ** -13` whose
   * low 192 bits are `0`, with relative error less than `2 ** -252.66`,
   * absolute error less than `2 ** -265.67`, and `|r| < 0.0001221`:
   * `p_3()`.
   *
   * @param {Qint} z The argument.
   * @returns {Qint} The approximation.
   */
  static #p3(z) {
    const P = Qint.P_3;
    let   r = P[0].mul11(z);

    r = P[1].add22(r);

    // The coefficients of degrees 15 and 16, and 11 to 14, have two limbs
    // not zero.
    for (let k = 2; k < 4; k++) {
      r = r.mul11(z);
      r = P[k].add22(r);
    }

    for (let k = 4; k < 8; k++) {
      r = r.mul21(z);
      r = P[k].add22(r);
    }

    // The coefficients of degrees 5 to 10, and below, have 256 bits.
    for (let k = 8; k < 14; k++) {
      r = r.mul31(z);
      r = P[k].add(r);
    }

    for (let k = 14; k < 18; k++) {
      r = r.mul41(z);
      r = P[k].add(r);
    }

    // The polynomial has no constant coefficient.
    return r.mul41(z);
  }

  /**
   * Multiplies a `number` by a power of two: `pow2()`, which does it in two
   * steps, so that a subnormal result is rounded once.
   *
   * @param {number} x The number.
   * @param {number} e The exponent, an integer from `-1075` to `1024`.
   * @returns {number} The product.
   */
  static #pow2(x, e) {
    if ((e & 1) !== 0) {
      x *= 2.0;
    }

    const half = FloatBits.fromWords(
      (((e >> 1) + 0x3ff) & 0x7ff) * 0x10_0000, 0);

    return (x * half) * half;
  }

  /**
   * Computes an approximation of `exp(y)`, for `|y| < 0.00016923`, with
   * relative error less than `2 ** -122.29`: `q_2()`.
   *
   * @param {Dint} y The argument.
   * @returns {Dint} The approximation.
   */
  static #q2(y) {
    const Q = Dint.Q_2;
    let   r = y.mul11(Q[0]);

    r = Q[1].add11(r);
    r = y.mul11(r);
    r = Q[2].add11(r);
    r = y.mul11(r);
    r = Q[3].add(r);
    r = y.mul(r);
    r = Q[4].add(r);
    r = y.mul(r);
    r = Q[5].add(r);
    r = y.mul(r);
    r = Q[6].add(r);
    r = y.mul(r);

    return Q[7].add(r);
  }

  /**
   * Computes an approximation of `exp(y)`, for `|y| < 0.00016923`, with
   * relative error less than `2 ** -241.11` and `0.999830 < r < 1.000170`:
   * `q_3()`.
   *
   * @param {Qint} y The argument.
   * @returns {Qint} The approximation.
   */
  static #q3(y) {
    const Q = Qint.Q_3;
    let   r = y.mul11(Q[0]);

    // The coefficients of degrees 13 and 14 have 64 bits only, and those of
    // 8 to 12, 128 bits.
    r = Q[1].add22(r);

    for (let k = 2; k < 7; k++) {
      r = y.mul22(r);
      r = Q[k].add22(r);
    }

    // The coefficients of degrees 0 to 7 have 256 bits; for the greater
    // degrees, the products are truncated to 3 limbs.
    for (let k = 7; k < 12; k++) {
      r = y.mul33(r);
      r = Q[k].add(r);
    }

    for (let k = 12; k < 15; k++) {
      r = y.mul(r);
      r = Q[k].add(r);
    }

    return r;
  }

  static {
    Object.freeze(this);
  }
}
