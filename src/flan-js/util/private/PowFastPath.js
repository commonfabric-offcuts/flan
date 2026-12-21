import { FloatBits } from '#p/FloatBits';
import { FloatFma } from '#p/FloatFma';

/**
 * The first phase of `FloatPow`'s power, in `number`s and pairs of them
 * ("double-double" values): an approximation of `x ** y` as `exp(y * log(x))`
 * with relative error less than `2 ** -63.797` (or `2 ** -57.579` where
 * `log(x)` cancels), and a test of whether every value within that error
 * rounds to the same `number`, which is then the correctly rounded power.
 * This is the algorithm `phase_1` of Hubrecht, Jeannerod, and Zimmermann's
 * "Towards a correctly-rounded and fast power function in binary64
 * arithmetic" (ARITH 2023), whose lemmas bound each step's error.
 *
 * Based on CORE-MATH's `src/binary64/pow/pow.c` (`log_1()`, `p_1()`,
 * `exp_1()`, `q_1()`, and the first phase of `cr_pow()`) and `pow.h` (the
 * operations on pairs, and the tables), by Tom Hubrecht and Paul Zimmermann,
 * MIT license (see `FloatPow`): each method names the function it ports, and
 * keeps its structure, its constants, and its tables. Each of CORE-MATH's
 * `fma()`s is {@link FloatFma}'s, or, at the two where the operation is exact
 * by construction (in {@link #log1}), a shorter form which is exact too:
 * either gives exactly what the operation gives, so that the bounds of the
 * proof hold here as they are.
 *
 * An instance holds the pair which the last step computed, where CORE-MATH's
 * functions write theirs through pointers: {@link #hi} and {@link #lo}. One
 * is made for each power computed.
 */
export class PowFastPath {
  /** @type {number} The high part of the last step's result. */
  #hi = 0;

  /** @type {number} The low part of the last step's result. */
  #lo = 0;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Computes `a * b` as a pair, exactly: `a_mul()`.
   *
   * @param {number} a The one factor.
   * @param {number} b The other factor.
   */
  #aMul(a, b) {
    const hi = a * b;

    this.#hi = hi;
    this.#lo = FloatFma.mulLow(a, b, hi);
  }

  /**
   * Computes `(ah + al) * (bh + bl) - al * bl` as a pair, which leaves out
   * `al * bl`, a negligible term where `al` and `bl` are each less than a
   * unit in the last place of `ah` and `bh`: `d_mul()`.
   *
   * @param {number} ah The high part of the one factor.
   * @param {number} al The low part of the one factor.
   * @param {number} bh The high part of the other factor.
   * @param {number} bl The low part of the other factor.
   */
  #dMul(ah, al, bh, bl) {
    this.#aMul(ah, bh);

    const t = FloatFma.fma(al, bh, this.#lo);

    this.#lo = FloatFma.fma(ah, bl, t);
  }

  /**
   * Computes an approximation of `exp(rh + rl)`, times `s`, as a pair `eh`,
   * `el` with relative error less than `2 ** -63.78597` and
   * `|el / eh| <= 2 ** -49.2999`, given `RHO1 <= rh <= RHO2`,
   * `|rl / rh| < 2 ** -23.8899`, and `|rl| < 2 ** -14.4187` (Lemma 7 of the
   * paper): `exp_1()`. Where `rh` is past `RHO3`, the result overflows
   * surely, and both parts are the greatest finite `number`, times `s`;
   * where it is below `RHO0`, it underflows surely, and both parts round to
   * zero; and where it is between those and `RHO1` or `RHO2`, or is `nan`,
   * both parts are `nan`, which fails the rounding test, deferring to the
   * second phase.
   *
   * @param {number} rh The high part of the exponent.
   * @param {number} rl The low part of the exponent.
   * @param {number} s The sign of the result, `1.0` or `-1.0`, which is
   *   `-1.0` only where `x` is negative and `y` an odd integer.
   */
  #exp1(rh, rl, s) {
    if (Number.isNaN(rh) || (rh > PowFastPath.#RHO2)) {
      if (rh > PowFastPath.#RHO3) {
        // Overflow, surely: both parts are the greatest finite `number`,
        // which rounds as the overflow does.
        this.#hi = Number.MAX_VALUE * s;
        this.#lo = Number.MAX_VALUE * s;
      } else {
        // Between `RHO2` and `RHO3`, overflow or not.
        this.#hi = NaN;
        this.#lo = NaN;
      }

      return;
    }

    if (rh < PowFastPath.#RHO1) {
      if (rh < PowFastPath.#RHO0) {
        // Underflow, surely.
        this.#hi = +0.0 * s;
        this.#lo = FloatBits.pow2(-1074) * (0.5 * s);
      } else {
        // Between `RHO0` and `RHO1`, which is deferred to the second phase.
        this.#hi = NaN;
        this.#lo = NaN;
      }

      return;
    }

    const k = PowFastPath.#roundEven(rh * PowFastPath.#INVLOG2);

    const zh = FloatFma.fma(PowFastPath.#LOG2H, -k, rh);
    const zl = FloatFma.fma(PowFastPath.#LOG2L, -k, rl);

    // `k` is an integer of magnitude less than `2 ** 23`.
    const bigM = (k >> 12) + 0x3ff;
    const i2   = (k >> 6) & 0x3f;
    const i1   = k & 0x3f;
    const t1   = PowFastPath.#T1[i2];
    const t2   = PowFastPath.#T2[i1];

    this.#dMul(t2[0], t2[1], t1[0], t1[1]);

    const eh = this.#hi;
    const el = this.#lo;

    this.#q1(zh + zl);
    this.#dMul(eh, el, this.#hi, this.#lo);

    // `1 < bigM < 2047` here, since the cases of possible underflow and
    // overflow are filtered out above.
    const d = FloatBits.fromWords(bigM * 0x10_0000, 0) * s;

    this.#hi *= d;
    this.#lo *= d;
  }

  /**
   * Computes `a + (bh + bl)` as a pair, where `|a| >= |bh|`: `fast_sum()`.
   *
   * @param {number} a The one addend.
   * @param {number} bh The high part of the other addend.
   * @param {number} bl The low part of the other addend.
   */
  #fastSum(a, bh, bl) {
    this.#fastTwoSum(a, bh);
    this.#lo += bl;
  }

  /**
   * Computes `a + bh` as a pair, exactly where `|a| >= |bh|`, with
   * `|lo| < ulp(hi)`: `fast_two_sum()`.
   *
   * @param {number} a The one addend.
   * @param {number} b The other addend.
   */
  #fastTwoSum(a, b) {
    const hi = a + b;
    const e  = hi - a;

    this.#hi = hi;
    this.#lo = b - e;
  }

  /**
   * Computes an approximation of `log(x)` as a pair `h`, `l` with
   * `|l| < 2 ** -23.89 * |h|` and error at most `elog * |log(x)|`, where
   * `elog` is `2 ** -73.527` if `x` is less than `1 / sqrt(2)` or more than
   * `sqrt(2)`, and `2 ** -67.0544` otherwise (Lemma 4 of the paper):
   * `log_1()`.
   *
   * @param {number} x The value, positive and finite.
   * @returns {number} `1` where `x` is near enough to `1.0` that the
   *   approximation's relative error may be the larger one (and `l` is then
   *   renormalized), and `0` otherwise.
   */
  #log1(x) {
    const high = FloatBits.high(x);
    const low  = FloatBits.low(x);
    let   e    = high >>> 20;
    let   m    = ((high & 0xf_ffff) * 0x1_0000_0000) + low;
    let   t;

    if (e !== 0) {
      t = FloatBits.fromWords((high & 0xf_ffff) | 0x3ff0_0000, low);
      m += 0x10_0000_0000_0000;
      e -= 0x3ff;
    } else {
      // `x` is subnormal.
      const k = (((high & 0xf_ffff) !== 0)
        ? Math.clz32(high & 0xf_ffff)
        : (32 + Math.clz32(low))) - 11;

      e = -0x3fe - k;
      m *= FloatBits.pow2(k);
      t = m * FloatBits.pow2(-52);
    }

    // Now `x = 2 ** e * t = 2 ** (e - 52) * m`, with `1 <= t < 2` and
    // `2 ** 52 <= m < 2 ** 53`; and `log(x) = log(t) + e * log(2)`.

    // If `m > sqrt(2)`, `t` is halved, so that `1 / sqrt(2) < t < sqrt(2)`.
    const c = (m >= 0x16_a09e_667f_3bcd) ? 1 : 0;

    e += c;

    // `i / 2 ** 8 <= t < (i + 1) / 2 ** 8`, and `181 <= i <= 362`.
    const scale = (c === 0) ? PowFastPath.#TWO_M44 : PowFastPath.#TWO_M45;
    const i     = Math.floor(m * scale);

    t *= (c === 0) ? 1.0 : 0.5;

    const r      = PowFastPath.#INVERSE[i - 181];
    const logInv = PowFastPath.#LOG_INV[i - 181];

    // `fma(r, t, -1.0)`, which is exact, since `r * t - 1` is representable
    // (see `#INVERSE`): so is `rt - 1.0`, by Sterbenz's lemma, as
    // `0.99 < rt < 1.01`, and so the sum, which is `r * t - 1`.
    const rt = r * t;
    const z  = (rt - 1.0) + FloatFma.mulLow(r, t, rt);

    // `fma(e, LOG2_H, logInv[0])`, whose product is exact, an integer of at
    // most 11 bits times one of 42 bits, so that this sum is its one rounding.
    const th = (e * PowFastPath.#LOG2_H) + logInv[0];
    const tl = FloatFma.fma(e, PowFastPath.#LOG2_L, logInv[1]);

    this.#fastSum(th, z, tl);

    const h = this.#hi;
    const l = this.#lo;

    this.#p1(z);
    this.#fastSum(h, this.#hi, l + this.#lo);

    if ((e === 0)
        && (Math.abs(this.#lo) > (Math.abs(this.#hi) * PowFastPath.#TWO_M24))) {
      this.#fastTwoSum(this.#hi, this.#lo);
      return 1;
    }

    return 0;
  }

  /**
   * Computes an approximation of `log(1 + z) - z` as a pair, with absolute
   * error less than `2 ** -75.492`, `|ph| < 2 ** -16.9`, and
   * `|pl| < 2 ** -25.446`, given `|z| <= 33 * 2 ** -13`, an integer multiple
   * of `2 ** -61` (Lemma 2 of the paper): `p_1()`.
   *
   * @param {number} z The argument.
   */
  #p1(z) {
    const P = PowFastPath.#P_1;

    this.#aMul(z, z);

    const wh = this.#hi;
    const wl = this.#lo;
    const t  = FloatFma.fma(P[5], z, P[4]);
    let   u  = FloatFma.fma(P[3], z, P[2]);
    let   v  = FloatFma.fma(P[1], z, P[0]);

    u = FloatFma.fma(t, wh, u);
    v = FloatFma.fma(u, wh, v);
    u = v * wh;

    this.#hi = -0.5 * wh;
    this.#lo = FloatFma.fma(u, z, -0.5 * wl);
  }

  /**
   * Computes the first phase of a power (see the class).
   *
   * @param {number} x The base, positive and finite.
   * @param {number} y The exponent, finite and not zero.
   * @param {number} s The sign of the result, `1.0` or `-1.0`.
   * @returns {?number} The power, correctly rounded, or `null` if it is not
   *   known here.
   */
  #powElseNull(x, y, s) {
    const cancel = this.#log1(x);
    let   lh     = this.#hi;
    let   ll     = this.#lo;

    // Avoids a spurious underflow or overflow in `y * log(x)`: the least
    // magnitude of `log(x)`, for `x` other than `1.0`, is about `2 ** -53`,
    // and the greatest is less than 745, so `y` must be at least
    // `2 ** -969` and less than `2 ** 1014`. Otherwise, the result is `nan`,
    // which defers to the second phase.
    const ey = (FloatBits.high(y) >>> 20) & 0x7ff;

    if ((ey < 0x36) || (ey >= 0x7f5)) {
      lh = NaN;
      ll = NaN;
    }

    // `y * log(x)` (Lemma 5 of the paper bounds its error).
    this.#sMul(y, lh, ll);
    this.#exp1(this.#hi, this.#lo, s);

    const resH   = this.#hi;
    const resL   = this.#lo;
    const err    = PowFastPath.#ERR[cancel];
    const resMin = resH + FloatFma.fma(err, -resH, resL);
    const resMax = resH + FloatFma.fma(err, resH, resL);

    // Returning `resMax` rather than `resMin` is better where the result
    // underflows, since `resMax` is then always `+0.0`.
    return (resMin === resMax) ? resMax : null;
  }

  /**
   * Computes an approximation of `exp(z)` as a pair, with relative error
   * less than `2 ** -64.902632` and `|ql| <= 2 ** -51.999`, given
   * `|z| < 2 ** -12.905` (Lemma 6 of the paper): `q_1()`.
   *
   * @param {number} z The argument.
   */
  #q1(z) {
    const Q = PowFastPath.#Q_1;
    let   q = FloatFma.fma(Q[4], z, Q[3]);

    q = FloatFma.fma(q, z, Q[2]);

    const h0 = FloatFma.fma(q, z, Q[1]);

    this.#aMul(z, h0);
    this.#fastSum(Q[0], this.#hi, this.#lo);
  }

  /**
   * Computes `a * (bh + bl)` as a pair, with error at most a unit in the
   * last place of `lo`: `s_mul()`.
   *
   * @param {number} a The one factor.
   * @param {number} bh The high part of the other factor.
   * @param {number} bl The low part of the other factor.
   */
  #sMul(a, bh, bl) {
    this.#aMul(a, bh);
    this.#lo = FloatFma.fma(a, bl, this.#lo);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<number>} The bounds on the first phase's relative
   * error, for `log(x)` without and with cancellation: `0x1.27p-64`, more
   * than `2 ** -63.797`, and `0x1.57p-58`, more than `2 ** -57.579` (`err`).
   */
  static #ERR = FloatBits.fromHexTable(['0x1.27p-64', '0x1.57p-58']);

  /** @type {number} `2 ** 12 / log(2)`, to 53 bits (`INVLOG2`). */
  static #INVLOG2 = FloatBits.fromHex('0x1.71547652b82fep+12');

  /**
   * @type {number} The high part of `log(2)`, a multiple of `2 ** -42`
   * (`LOG2_H`), so that its product by an exponent is exact.
   */
  static #LOG2_H = FloatBits.fromHex('0x1.62e42fefa38p-1');

  /** @type {number} The low part of `log(2)` (`LOG2_L`). */
  static #LOG2_L = FloatBits.fromHex('0x1.ef35793c7673p-45');

  /** @type {number} The high part of `log(2) / 2 ** 12` (`LOG2H`). */
  static #LOG2H = FloatBits.fromHex('0x1.62e42fefa39efp-13');

  /** @type {number} The low part of `log(2) / 2 ** 12` (`LOG2L`). */
  static #LOG2L = FloatBits.fromHex('0x1.abc9e3b39803fp-68');

  /** @type {number} `2 ** -24`. */
  static #TWO_M24 = FloatBits.pow2(-24);

  /** @type {number} `2 ** -44`. */
  static #TWO_M44 = FloatBits.pow2(-44);

  /** @type {number} `2 ** -45`. */
  static #TWO_M45 = FloatBits.pow2(-45);

  /**
   * @type {number} The exponent below which the power underflows surely
   * (`RHO0`).
   */
  static #RHO0 = FloatBits.fromHex('-0x1.74910ee4e8a27p+9');

  /**
   * @type {number} The least exponent which the first phase takes
   * (`RHO1`), which CORE-MATH found by experiment, so as to avoid a
   * spurious underflow in the low part of the result.
   */
  static #RHO1 = FloatBits.fromHex('-0x1.483b8cca421afp+9');

  /**
   * @type {number} The greatest exponent which the first phase takes
   * (`RHO2`).
   */
  static #RHO2 = FloatBits.fromHex('0x1.62e42e709a95bp+9');

  /**
   * @type {number} The exponent above which the power overflows surely
   * (`RHO3`).
   */
  static #RHO3 = FloatBits.fromHex('0x1.62e4316ea5df9p+9');

  /**
   * @type {ReadonlyArray<number>} For `181 <= i <= 362`, at index `i - 181`,
   * `r[i]`, a 9-bit approximation of `1 / x` for
   * `i * 2 ** -8 <= x < (i + 1) * 2 ** -8`, such that `r[i] * x - 1` is
   * representable exactly in 53 bits for every such `x`, and
   * `|r[i] * x - 1| <= 0.0040283203125`, which is `33 * 2 ** -13`, the bound
   * {@link #p1} requires of its argument (`_INVERSE`). The bound is reached, at
   * `i = 199`, by `r[i] = 1.28125` (`0x1.48p+0`) and `x = 0.77734375`
   * (`0x1.8ep-1`), where `r[i] * x - 1` is `-33 / 8192`.
   */
  static #INVERSE = FloatBits.fromHexTable([
    '0x1.69p+0', '0x1.67p+0', '0x1.65p+0', '0x1.63p+0', '0x1.61p+0',
    '0x1.5fp+0', '0x1.5ep+0', '0x1.5cp+0', '0x1.5ap+0', '0x1.58p+0',
    '0x1.56p+0', '0x1.54p+0', '0x1.53p+0', '0x1.51p+0', '0x1.4fp+0',
    '0x1.4ep+0', '0x1.4cp+0', '0x1.4ap+0', '0x1.48p+0', '0x1.47p+0',
    '0x1.45p+0', '0x1.44p+0', '0x1.42p+0', '0x1.4p+0', '0x1.3fp+0', '0x1.3dp+0',
    '0x1.3cp+0', '0x1.3ap+0', '0x1.39p+0', '0x1.37p+0', '0x1.36p+0',
    '0x1.34p+0', '0x1.33p+0', '0x1.32p+0', '0x1.3p+0', '0x1.2fp+0', '0x1.2dp+0',
    '0x1.2cp+0', '0x1.2bp+0', '0x1.29p+0', '0x1.28p+0', '0x1.27p+0',
    '0x1.25p+0', '0x1.24p+0', '0x1.23p+0', '0x1.21p+0', '0x1.2p+0', '0x1.1fp+0',
    '0x1.1ep+0', '0x1.1cp+0', '0x1.1bp+0', '0x1.1ap+0', '0x1.19p+0',
    '0x1.17p+0', '0x1.16p+0', '0x1.15p+0', '0x1.14p+0', '0x1.13p+0',
    '0x1.12p+0', '0x1.1p+0', '0x1.0fp+0', '0x1.0ep+0', '0x1.0dp+0', '0x1.0cp+0',
    '0x1.0bp+0', '0x1.0ap+0', '0x1.09p+0', '0x1.08p+0', '0x1.07p+0',
    '0x1.06p+0', '0x1.05p+0', '0x1.04p+0', '0x1.03p+0', '0x1.02p+0',
    '0x1.00p+0', '0x1.00p+0', '0x1.fdp-1', '0x1.fbp-1', '0x1.f9p-1',
    '0x1.f7p-1', '0x1.f5p-1', '0x1.f3p-1', '0x1.f1p-1', '0x1.fp-1', '0x1.eep-1',
    '0x1.ecp-1', '0x1.eap-1', '0x1.e8p-1', '0x1.e6p-1', '0x1.e5p-1',
    '0x1.e3p-1', '0x1.e1p-1', '0x1.dfp-1', '0x1.ddp-1', '0x1.dcp-1',
    '0x1.dap-1', '0x1.d8p-1', '0x1.d7p-1', '0x1.d5p-1', '0x1.d3p-1',
    '0x1.d2p-1', '0x1.dp-1', '0x1.cep-1', '0x1.cdp-1', '0x1.cbp-1', '0x1.c9p-1',
    '0x1.c8p-1', '0x1.c6p-1', '0x1.c5p-1', '0x1.c3p-1', '0x1.c2p-1', '0x1.cp-1',
    '0x1.bfp-1', '0x1.bdp-1', '0x1.bcp-1', '0x1.bap-1', '0x1.b9p-1',
    '0x1.b7p-1', '0x1.b6p-1', '0x1.b4p-1', '0x1.b3p-1', '0x1.b1p-1', '0x1.bp-1',
    '0x1.aep-1', '0x1.adp-1', '0x1.acp-1', '0x1.aap-1', '0x1.a9p-1',
    '0x1.a7p-1', '0x1.a6p-1', '0x1.a5p-1', '0x1.a3p-1', '0x1.a2p-1',
    '0x1.a1p-1', '0x1.9fp-1', '0x1.9ep-1', '0x1.9dp-1', '0x1.9cp-1',
    '0x1.9ap-1', '0x1.99p-1', '0x1.98p-1', '0x1.96p-1', '0x1.95p-1',
    '0x1.94p-1', '0x1.93p-1', '0x1.91p-1', '0x1.9p-1', '0x1.8fp-1', '0x1.8ep-1',
    '0x1.8dp-1', '0x1.8bp-1', '0x1.8ap-1', '0x1.89p-1', '0x1.88p-1',
    '0x1.87p-1', '0x1.86p-1', '0x1.84p-1', '0x1.83p-1', '0x1.82p-1',
    '0x1.81p-1', '0x1.8p-1', '0x1.7fp-1', '0x1.7ep-1', '0x1.7cp-1', '0x1.7bp-1',
    '0x1.7ap-1', '0x1.79p-1', '0x1.78p-1', '0x1.77p-1', '0x1.76p-1',
    '0x1.75p-1', '0x1.74p-1', '0x1.73p-1', '0x1.72p-1', '0x1.71p-1', '0x1.7p-1',
    '0x1.6fp-1', '0x1.6ep-1', '0x1.6dp-1', '0x1.6cp-1', '0x1.6bp-1',
    '0x1.6ap-1'
  ]);

  /**
   * @type {ReadonlyArray<ReadonlyArray<number>>} For `181 <= i <= 362`, at
   * index `i - 181`, the pair `(h, l)` which is the nearest approximation of
   * `-log(r[i])` (see {@link #INVERSE}), `h` an integer multiple of `2 ** -42`,
   * with error at most `2 ** -97` (`_LOG_INV`).
   */
  static #LOG_INV = FloatBits.fromHexTable([
    ['-0x1.5ff3070a79p-2', '-0x1.e9e439f105039p-45'],
    ['-0x1.5a42ab0f4dp-2', '0x1.e63af2df7ba69p-50'],
    ['-0x1.548a2c3addp-2', '-0x1.3167e63081cf7p-45'],
    ['-0x1.4ec97326p-2', '-0x1.34d7aaf04d104p-45'],
    ['-0x1.4900680401p-2', '0x1.8bccffe1a0f8cp-44'],
    ['-0x1.432ef2a04fp-2', '0x1.fb129931715adp-44'],
    ['-0x1.404308686ap-2', '-0x1.f8ef43049f7d3p-44'],
    ['-0x1.3a64c55694p-2', '-0x1.7a71cbcd735dp-44'],
    ['-0x1.347dd9a988p-2', '0x1.5594dd4c58092p-45'],
    ['-0x1.2e8e2bae12p-2', '0x1.67b1e99b72bd8p-45'],
    ['-0x1.2895a13de8p-2', '-0x1.a8d7ad24c13fp-44'],
    ['-0x1.22941fbcf8p-2', '0x1.a6976f5eb0963p-44'],
    ['-0x1.1f8ff9e48ap-2', '-0x1.7946c040cbe77p-45'],
    ['-0x1.1980d2dd42p-2', '-0x1.b7b3a7a361c9ap-45'],
    ['-0x1.136870293bp-2', '0x1.d3e8499d67123p-44'],
    ['-0x1.1058bf9ae5p-2', '0x1.4ab9d817d52cdp-44'],
    ['-0x1.0a324e2739p-2', '-0x1.c6bee7ef4030ep-47'],
    ['-0x1.0402594b4dp-2', '-0x1.036b89ef42d7fp-48'],
    ['-0x1.fb9186d5e4p-3', '0x1.d572aab993c87p-47'],
    ['-0x1.f550a564b8p-3', '0x1.323e3a09202fep-45'],
    ['-0x1.e8c0252aa6p-3', '0x1.6805b80e8e6ffp-45'],
    ['-0x1.e27076e2bp-3', '0x1.a342c2af0003cp-44'],
    ['-0x1.d5c216b4fcp-3', '0x1.1ba91bbca681bp-45'],
    ['-0x1.c8ff7c79aap-3', '0x1.7794f689f8434p-45'],
    ['-0x1.c2968558c2p-3', '0x1.cfd73dee38a4p-45'],
    ['-0x1.b5b519e8fcp-3', '0x1.4b722ec011f31p-44'],
    ['-0x1.af3c94e80cp-3', '0x1.a4e633fcd9066p-52'],
    ['-0x1.a23bc1fe2cp-3', '0x1.539cd91dc9f0bp-44'],
    ['-0x1.9bb362e7ep-3', '0x1.1f2a8a1ce0ffcp-45'],
    ['-0x1.8e928de886p-3', '-0x1.a8154b13d72d5p-44'],
    ['-0x1.87fa06520cp-3', '-0x1.22120401202fcp-44'],
    ['-0x1.7ab890210ep-3', '0x1.bdb9072534a58p-45'],
    ['-0x1.740f8f5404p-3', '0x1.0b66c99018aa1p-44'],
    ['-0x1.6d60fe719ep-3', '0x1.bc6e557134767p-44'],
    ['-0x1.5ff3070a7ap-3', '0x1.8586f183bebf2p-44'],
    ['-0x1.59338d9982p-3', '-0x1.0ba68b7555d4ap-48'],
    ['-0x1.4ba36f39a6p-3', '0x1.4354bb3f219e5p-44'],
    ['-0x1.44d2b6ccb8p-3', '0x1.70cc16135783cp-46'],
    ['-0x1.3dfc2b0eccp-3', '-0x1.8a72a62b8c13fp-45'],
    ['-0x1.303d718e48p-3', '0x1.680b5ce3ecb05p-50'],
    ['-0x1.29552f82p-3', '0x1.5b967f4471dfcp-44'],
    ['-0x1.2266f190a6p-3', '0x1.4d20ab840e7f6p-45'],
    ['-0x1.1478584674p-3', '-0x1.563451027c75p-46'],
    ['-0x1.0d77e7cd08p-3', '-0x1.cb2cd2ee2f482p-44'],
    ['-0x1.0671512ca6p-3', '0x1.a47579cdc0a3dp-45'],
    ['-0x1.f0a30c0118p-4', '0x1.d599e83368e91p-44'],
    ['-0x1.e27076e2bp-4', '0x1.a342c2af0003cp-45'],
    ['-0x1.d4313d66ccp-4', '0x1.9454379135713p-45'],
    ['-0x1.c5e548f5bcp-4', '-0x1.d0c57585fbe06p-46'],
    ['-0x1.a926d3a4acp-4', '-0x1.563650bd22a9cp-44'],
    ['-0x1.9ab4246204p-4', '0x1.8a64826787061p-45'],
    ['-0x1.8c345d6318p-4', '-0x1.b20f5acb42a66p-44'],
    ['-0x1.7da766d7bp-4', '-0x1.2cc844480c89bp-44'],
    ['-0x1.60658a9374p-4', '-0x1.0c3b1dee9c4f8p-44'],
    ['-0x1.51b073f06p-4', '-0x1.83f69278e686ap-44'],
    ['-0x1.42edcbea64p-4', '-0x1.bc0eeea7c9acdp-46'],
    ['-0x1.341d7961bcp-4', '-0x1.1d0929983761p-44'],
    ['-0x1.253f62f0ap-4', '-0x1.416f8fb69a701p-44'],
    ['-0x1.16536eea38p-4', '0x1.47c5e768fa309p-46'],
    ['-0x1.f0a30c0118p-5', '0x1.d599e83368e91p-45'],
    ['-0x1.d276b8adbp-5', '-0x1.6a423c78a64bp-46'],
    ['-0x1.b42dd71198p-5', '0x1.c827ae5d6704cp-46'],
    ['-0x1.95c830ec9p-5', '0x1.c148297c5feb8p-45'],
    ['-0x1.77458f633p-5', '0x1.181dce586af09p-44'],
    ['-0x1.58a5bafc9p-5', '0x1.b2b739570ad39p-45'],
    ['-0x1.39e87b9fe8p-5', '-0x1.eafd480ad9015p-44'],
    ['-0x1.1b0d98924p-5', '0x1.3401e9ae889bbp-44'],
    ['-0x1.f829b0e78p-6', '-0x1.980267c7e09e4p-45'],
    ['-0x1.b9fc027bp-6', '0x1.b9a010ae6922ap-44'],
    ['-0x1.7b91b07d6p-6', '0x1.3b955b602ace4p-44'],
    ['-0x1.3cea44347p-6', '0x1.6a2c432d6a40bp-44'],
    ['-0x1.fc0a8b0fcp-7', '-0x1.f1e7cf6d3a69cp-50'],
    ['-0x1.7dc475f82p-7', '0x1.eb1245b5da1f5p-44'],
    ['-0x1.fe02a6b1p-8', '-0x1.9e23f0dda40e4p-46'], ['0', '0'], ['0', '0'],
    ['0x1.812121458p-8', '0x1.ad50382973f27p-46'],
    ['0x1.41929f968p-7', '0x1.977c755d01368p-46'],
    ['0x1.c317384c8p-7', '-0x1.41f33fcefb9fep-44'],
    ['0x1.228fb1feap-6', '0x1.713e3284991fep-45'],
    ['0x1.63d617869p-6', '0x1.7abf389596542p-47'],
    ['0x1.a55f548c6p-6', '-0x1.de0709f2d03c9p-45'],
    ['0x1.e72bf2814p-6', '-0x1.8d75149774d47p-45'],
    ['0x1.0415d89e78p-5', '-0x1.dddc7f461c516p-44'],
    ['0x1.252f32f8dp-5', '0x1.83e9ae021b67bp-45'],
    ['0x1.466aed42ep-5', '-0x1.c167375bdfd28p-45'],
    ['0x1.67c94f2d48p-5', '0x1.dac20827cca0cp-44'],
    ['0x1.894aa149f8p-5', '0x1.9a19a8be97661p-44'],
    ['0x1.aaef2d0fbp-5', '0x1.0fc1a353bb42ep-45'],
    ['0x1.bbcebfc69p-5', '-0x1.7bf868c317c2ap-46'],
    ['0x1.dda8adc68p-5', '-0x1.1b1ac64d9e42fp-45'],
    ['0x1.ffa6911ab8p-5', '0x1.3008c98381a8fp-45'],
    ['0x1.10e45b3cbp-4', '-0x1.7cf69284a3465p-44'],
    ['0x1.2207b5c784p-4', '0x1.49d8cfc10c7bfp-44'],
    ['0x1.2aa04a447p-4', '0x1.7a48ba8b1cb41p-44'],
    ['0x1.3bdf5a7d2p-4', '-0x1.19bd0ad125895p-44'],
    ['0x1.4d3115d208p-4', '-0x1.53a2582f4e1efp-48'],
    ['0x1.55e10050ep-4', '0x1.c1d740c53c72ep-47'],
    ['0x1.674f089364p-4', '0x1.a79994c9d3302p-44'],
    ['0x1.78d02263d8p-4', '0x1.69b5794b69fb7p-47'],
    ['0x1.8197e2f41p-4', '-0x1.c0fe460d20041p-44'],
    ['0x1.9335e5d594p-4', '0x1.3115c3abd47dap-45'],
    ['0x1.a4e7640b1cp-4', '-0x1.e42b6b94407c8p-47'],
    ['0x1.adc77ee5bp-4', '-0x1.573b209c31904p-44'],
    ['0x1.bf968769fcp-4', '0x1.4218c8d824283p-45'],
    ['0x1.d179788218p-4', '0x1.36433b5efbeedp-44'],
    ['0x1.da72763844p-4', '0x1.a89401fa71733p-46'],
    ['0x1.ec739830ap-4', '0x1.11fcba80cdd1p-44'],
    ['0x1.f57bc7d9p-4', '0x1.76a6c9ea8b04ep-46'],
    ['0x1.03cdc0a51ep-3', '0x1.81a9cf169fc5cp-44'],
    ['0x1.08598b59e4p-3', '-0x1.7e5dd7009902cp-45'],
    ['0x1.1178e8227ep-3', '0x1.1ef78ce2d07f2p-45'],
    ['0x1.160c8024b2p-3', '0x1.ec2d2a9009e3dp-45'],
    ['0x1.1f3b925f26p-3', '-0x1.5f74e9b083633p-46'],
    ['0x1.23d712a49cp-3', '0x1.00d238fd3df5cp-46'],
    ['0x1.2d1610c868p-3', '0x1.39d6ccb81b4a1p-47'],
    ['0x1.31b994d3a4p-3', '0x1.f098ee3a5081p-44'],
    ['0x1.3b08b6758p-3', '-0x1.aade8f29320fbp-44'],
    ['0x1.3fb45a5992p-3', '0x1.19713c0cae559p-44'],
    ['0x1.4913d8333cp-3', '-0x1.53e43558124c4p-44'],
    ['0x1.4dc7b897bcp-3', '0x1.c79b60ae1ff0fp-47'],
    ['0x1.5737cc9018p-3', '0x1.9baa7a6b887f6p-44'],
    ['0x1.5bf406b544p-3', '-0x1.27023eb68981cp-46'],
    ['0x1.6574ebe8c2p-3', '-0x1.98c1d34f0f462p-44'],
    ['0x1.6a399dabbep-3', '-0x1.8f934e66a15a6p-44'],
    ['0x1.6f0128b756p-3', '0x1.577390d31ef0fp-44'],
    ['0x1.7898d85444p-3', '0x1.8e67be3dbaf3fp-44'],
    ['0x1.7d6903caf6p-3', '-0x1.4c06b17c301d7p-45'],
    ['0x1.871213750ep-3', '0x1.328eb42f9af75p-44'],
    ['0x1.8beafeb39p-3', '-0x1.73d54aae92cd1p-47'],
    ['0x1.90c6db9fccp-3', '-0x1.935f57718d7cap-46'],
    ['0x1.9a8778debap-3', '0x1.470fa3efec39p-44'],
    ['0x1.9f6c40708ap-3', '-0x1.337d94bcd3f43p-44'],
    ['0x1.a454082e6ap-3', '0x1.60a77c81f7171p-44'],
    ['0x1.ae2ca6f672p-3', '0x1.7a8d5ae54f55p-44'],
    ['0x1.b31d8575bcp-3', '0x1.c794e562a63cbp-44'],
    ['0x1.b811730b82p-3', '0x1.e90683b9cd768p-46'],
    ['0x1.bd087383bep-3', '-0x1.d4bc4595412b6p-45'],
    ['0x1.c6ffbc6fp-3', '0x1.ee138d3a69d43p-44'],
    ['0x1.cc000c9db4p-3', '-0x1.d6d585d57aff9p-46'],
    ['0x1.d1037f2656p-3', '-0x1.84a7e75b6f6e4p-47'],
    ['0x1.db13db0d48p-3', '0x1.2806a847527e6p-44'],
    ['0x1.e020cc6236p-3', '-0x1.52b00adb91424p-45'],
    ['0x1.e530effe72p-3', '-0x1.fdbdbb13f7c18p-44'],
    ['0x1.ea4449f04ap-3', '0x1.5e91663732a36p-44'],
    ['0x1.f474b134ep-3', '-0x1.bae49f1df7b5ep-44'],
    ['0x1.f991c6cb3cp-3', '-0x1.90d04cd7cc834p-44'],
    ['0x1.feb2233eap-3', '0x1.f3418de00938bp-45'],
    ['0x1.01eae5626cp-2', '0x1.a43dcfade85aep-44'],
    ['0x1.047e60cde8p-2', '0x1.dbdf10d397f3cp-45'],
    ['0x1.09aa572e6cp-2', '0x1.b50a1e1734342p-44'],
    ['0x1.0c42d67616p-2', '0x1.7188b163ceae9p-45'],
    ['0x1.0edd060b78p-2', '0x1.019b52d8435f5p-47'],
    ['0x1.1178e8227ep-2', '0x1.1ef78ce2d07f2p-44'],
    ['0x1.14167ef367p-2', '0x1.e0c07824daaf5p-44'],
    ['0x1.16b5ccbadp-2', '-0x1.23299042d74bfp-44'],
    ['0x1.1bf99635a7p-2', '-0x1.1ac89575c2125p-44'],
    ['0x1.1e9e16788ap-2', '-0x1.82eaed3c8b65ep-44'],
    ['0x1.214456d0ecp-2', '-0x1.caf0428b728a3p-44'],
    ['0x1.23ec5991ecp-2', '-0x1.6dbe448a2e522p-44'],
    ['0x1.269621134ep-2', '-0x1.1b61f10522625p-44'],
    ['0x1.2941afb187p-2', '-0x1.210c2b730e28bp-44'],
    ['0x1.2bef07cdc9p-2', '0x1.a9cfa4a5004f4p-45'],
    ['0x1.314f1e1d36p-2', '-0x1.8e27ad3213cb8p-45'],
    ['0x1.3401e12aedp-2', '-0x1.17c73556e291dp-44'],
    ['0x1.36b6776be1p-2', '0x1.16ecdb0f177c8p-46'],
    ['0x1.396ce359bcp-2', '-0x1.5839c5663663dp-47'],
    ['0x1.3c25277333p-2', '0x1.83b54b606bd5cp-46'],
    ['0x1.3edf463c17p-2', '-0x1.f067c297f2c3fp-44'],
    ['0x1.419b423d5fp-2', '-0x1.ce379226de3ecp-44'],
    ['0x1.44591e053ap-2', '-0x1.6e95892923d88p-47'],
    ['0x1.4718dc271cp-2', '0x1.06c18fb4c14c5p-44'],
    ['0x1.49da7f3bccp-2', '0x1.07b334daf4b9ap-44'],
    ['0x1.4c9e09e173p-2', '-0x1.e20891b0ad8a4p-45'],
    ['0x1.4f637ebbaap-2', '-0x1.fc158cb3124b9p-44'],
    ['0x1.522ae0738ap-2', '0x1.ebe708164c759p-45'],
    ['0x1.54f431b7bep-2', '0x1.a8954c0910952p-46'],
    ['0x1.57bf753c8dp-2', '0x1.fadedee5d40efp-46'],
    ['0x1.5a8cadbbeep-2', '-0x1.7c79b0af7ecf8p-48'],
    ['0x1.5d5bddf596p-2', '-0x1.a0b2a08a465dcp-47'],
    ['0x1.602d08af09p-2', '0x1.ebe9176df3f65p-46'],
    ['0x1.630030b3abp-2', '-0x1.db623e731aep-45']
  ]);

  /**
   * @type {ReadonlyArray<ReadonlyArray<number>>} For `0 <= i < 64`, the pair
   * `(h, l)` which is the best approximation of `2 ** (i / 64)`, with error
   * less than `2 ** -107` (`T1`).
   */
  static #T1 = FloatBits.fromHexTable([
    ['0x1p+0', '0x0p+0'], ['0x1.02c9a3e778061p+0', '-0x1.19083535b085dp-56'],
    ['0x1.059b0d3158574p+0', '0x1.d73e2a475b465p-55'],
    ['0x1.0874518759bc8p+0', '0x1.186be4bb284ffp-57'],
    ['0x1.0b5586cf9890fp+0', '0x1.8a62e4adc610bp-54'],
    ['0x1.0e3ec32d3d1a2p+0', '0x1.03a1727c57b53p-59'],
    ['0x1.11301d0125b51p+0', '-0x1.6c51039449b3ap-54'],
    ['0x1.1429aaea92dep+0', '-0x1.32fbf9af1369ep-54'],
    ['0x1.172b83c7d517bp+0', '-0x1.19041b9d78a76p-55'],
    ['0x1.1a35beb6fcb75p+0', '0x1.e5b4c7b4968e4p-55'],
    ['0x1.1d4873168b9aap+0', '0x1.e016e00a2643cp-54'],
    ['0x1.2063b88628cd6p+0', '0x1.dc775814a8495p-55'],
    ['0x1.2387a6e756238p+0', '0x1.9b07eb6c70573p-54'],
    ['0x1.26b4565e27cddp+0', '0x1.2bd339940e9d9p-55'],
    ['0x1.29e9df51fdee1p+0', '0x1.612e8afad1255p-55'],
    ['0x1.2d285a6e4030bp+0', '0x1.0024754db41d5p-54'],
    ['0x1.306fe0a31b715p+0', '0x1.6f46ad23182e4p-55'],
    ['0x1.33c08b26416ffp+0', '0x1.32721843659a6p-54'],
    ['0x1.371a7373aa9cbp+0', '-0x1.63aeabf42eae2p-54'],
    ['0x1.3a7db34e59ff7p+0', '-0x1.5e436d661f5e3p-56'],
    ['0x1.3dea64c123422p+0', '0x1.ada0911f09ebcp-55'],
    ['0x1.4160a21f72e2ap+0', '-0x1.ef3691c309278p-58'],
    ['0x1.44e086061892dp+0', '0x1.89b7a04ef80dp-59'],
    ['0x1.486a2b5c13cdp+0', '0x1.3c1a3b69062fp-56'],
    ['0x1.4bfdad5362a27p+0', '0x1.d4397afec42e2p-56'],
    ['0x1.4f9b2769d2ca7p+0', '-0x1.4b309d25957e3p-54'],
    ['0x1.5342b569d4f82p+0', '-0x1.07abe1db13cadp-55'],
    ['0x1.56f4736b527dap+0', '0x1.9bb2c011d93adp-54'],
    ['0x1.5ab07dd485429p+0', '0x1.6324c054647adp-54'],
    ['0x1.5e76f15ad2148p+0', '0x1.ba6f93080e65ep-54'],
    ['0x1.6247eb03a5585p+0', '-0x1.383c17e40b497p-54'],
    ['0x1.6623882552225p+0', '-0x1.bb60987591c34p-54'],
    ['0x1.6a09e667f3bcdp+0', '-0x1.bdd3413b26456p-54'],
    ['0x1.6dfb23c651a2fp+0', '-0x1.bbe3a683c88abp-57'],
    ['0x1.71f75e8ec5f74p+0', '-0x1.16e4786887a99p-55'],
    ['0x1.75feb564267c9p+0', '-0x1.0245957316dd3p-54'],
    ['0x1.7a11473eb0187p+0', '-0x1.41577ee04992fp-55'],
    ['0x1.7e2f336cf4e62p+0', '0x1.05d02ba15797ep-56'],
    ['0x1.82589994cce13p+0', '-0x1.d4c1dd41532d8p-54'],
    ['0x1.868d99b4492edp+0', '-0x1.fc6f89bd4f6bap-54'],
    ['0x1.8ace5422aa0dbp+0', '0x1.6e9f156864b27p-54'],
    ['0x1.8f1ae99157736p+0', '0x1.5cc13a2e3976cp-55'],
    ['0x1.93737b0cdc5e5p+0', '-0x1.75fc781b57ebcp-57'],
    ['0x1.97d829fde4e5p+0', '-0x1.d185b7c1b85d1p-54'],
    ['0x1.9c49182a3f09p+0', '0x1.c7c46b071f2bep-56'],
    ['0x1.a0c667b5de565p+0', '-0x1.359495d1cd533p-54'],
    ['0x1.a5503b23e255dp+0', '-0x1.d2f6edb8d41e1p-54'],
    ['0x1.a9e6b5579fdbfp+0', '0x1.0fac90ef7fd31p-54'],
    ['0x1.ae89f995ad3adp+0', '0x1.7a1cd345dcc81p-54'],
    ['0x1.b33a2b84f15fbp+0', '-0x1.2805e3084d708p-57'],
    ['0x1.b7f76f2fb5e47p+0', '-0x1.5584f7e54ac3bp-56'],
    ['0x1.bcc1e904bc1d2p+0', '0x1.23dd07a2d9e84p-55'],
    ['0x1.c199bdd85529cp+0', '0x1.11065895048ddp-55'],
    ['0x1.c67f12e57d14bp+0', '0x1.2884dff483cadp-54'],
    ['0x1.cb720dcef9069p+0', '0x1.503cbd1e949dbp-56'],
    ['0x1.d072d4a07897cp+0', '-0x1.cbc3743797a9cp-54'],
    ['0x1.d5818dcfba487p+0', '0x1.2ed02d75b3707p-55'],
    ['0x1.da9e603db3285p+0', '0x1.c2300696db532p-54'],
    ['0x1.dfc97337b9b5fp+0', '-0x1.1a5cd4f184b5cp-54'],
    ['0x1.e502ee78b3ff6p+0', '0x1.39e8980a9cc8fp-55'],
    ['0x1.ea4afa2a490dap+0', '-0x1.e9c23179c2893p-54'],
    ['0x1.efa1bee615a27p+0', '0x1.dc7f486a4b6bp-54'],
    ['0x1.f50765b6e454p+0', '0x1.9d3e12dd8a18bp-54'],
    ['0x1.fa7c1819e90d8p+0', '0x1.74853f3a5931ep-55']
  ]);

  /**
   * @type {ReadonlyArray<ReadonlyArray<number>>} For `0 <= i < 64`, the pair
   * `(h, l)` which is the best approximation of `2 ** (i / 2 ** 12)`, with
   * error less than `2 ** -107` (`T2`).
   */
  static #T2 = FloatBits.fromHexTable([
    ['0x1p+0', '0x0p+0'], ['0x1.000b175effdc7p+0', '0x1.ae8e38c59c72ap-54'],
    ['0x1.00162f3904052p+0', '-0x1.7b5d0d58ea8f4p-58'],
    ['0x1.0021478e11ce6p+0', '0x1.4115cb6b16a8ep-54'],
    ['0x1.002c605e2e8cfp+0', '-0x1.d7c96f201bb2fp-55'],
    ['0x1.003779a95f959p+0', '0x1.84711d4c35e9fp-54'],
    ['0x1.0042936faa3d8p+0', '-0x1.0484245243777p-55'],
    ['0x1.004dadb113dap+0', '-0x1.4b237da2025f9p-54'],
    ['0x1.0058c86da1c0ap+0', '-0x1.5e00e62d6b30dp-56'],
    ['0x1.0063e3a559473p+0', '0x1.a1d6cedbb9481p-54'],
    ['0x1.006eff583fc3dp+0', '-0x1.4acf197a00142p-54'],
    ['0x1.007a1b865a8cap+0', '-0x1.eaf2ea42391a5p-57'],
    ['0x1.0085382faef83p+0', '0x1.da93f90835f75p-56'],
    ['0x1.00905554425d4p+0', '-0x1.6a79084ab093cp-55'],
    ['0x1.009b72f41a12bp+0', '0x1.86364f8fbe8f8p-54'],
    ['0x1.00a6910f3b6fdp+0', '-0x1.82e8e14e3110ep-55'],
    ['0x1.00b1afa5abcbfp+0', '-0x1.4f6b2a7609f71p-55'],
    ['0x1.00bcceb7707ecp+0', '-0x1.e1a258ea8f71bp-56'],
    ['0x1.00c7ee448ee02p+0', '0x1.4362ca5bc26f1p-56'],
    ['0x1.00d30e4d0c483p+0', '0x1.095a56c919d02p-54'],
    ['0x1.00de2ed0ee0f5p+0', '-0x1.406ac4e81a645p-57'],
    ['0x1.00e94fd0398ep+0', '0x1.b5a6902767e09p-54'],
    ['0x1.00f4714af41d3p+0', '-0x1.91b2060859321p-54'],
    ['0x1.00ff93412315cp+0', '0x1.427068ab22306p-55'],
    ['0x1.010ab5b2cbd11p+0', '0x1.c1d0660524e08p-54'],
    ['0x1.0115d89ff3a8bp+0', '-0x1.e7bdfb3204be8p-54'],
    ['0x1.0120fc089ff63p+0', '0x1.843aa8b9cbbc6p-55'],
    ['0x1.012c1fecd613bp+0', '-0x1.34104ee7edae9p-56'],
    ['0x1.0137444c9b5b5p+0', '-0x1.2b6aeb6176892p-56'],
    ['0x1.01426927f5278p+0', '0x1.a8cd33b8a1bb3p-56'],
    ['0x1.014d8e7ee8d2fp+0', '0x1.2edc08e5da99ap-56'],
    ['0x1.0158b4517bb88p+0', '0x1.57ba2dc7e0c73p-55'],
    ['0x1.0163da9fb3335p+0', '0x1.b61299ab8cdb7p-54'],
    ['0x1.016f0169949edp+0', '-0x1.90565902c5f44p-54'],
    ['0x1.017a28af25567p+0', '0x1.70fc41c5c2d53p-55'],
    ['0x1.018550706ab62p+0', '0x1.4b9a6e145d76cp-54'],
    ['0x1.019078ad6a19fp+0', '-0x1.008eff5142bf9p-56'],
    ['0x1.019ba16628de2p+0', '-0x1.77669f033c7dep-54'],
    ['0x1.01a6ca9aac5f3p+0', '-0x1.09bb78eeead0ap-54'],
    ['0x1.01b1f44af9f9ep+0', '0x1.371231477ece5p-54'],
    ['0x1.01bd1e77170b4p+0', '0x1.5e7626621eb5bp-56'],
    ['0x1.01c8491f08f08p+0', '-0x1.bc72b100828a5p-54'],
    ['0x1.01d37442d507p+0', '-0x1.ce39cbbab8bbep-57'],
    ['0x1.01de9fe280ac8p+0', '0x1.16996709da2e2p-55'],
    ['0x1.01e9cbfe113efp+0', '-0x1.c11f5239bf535p-55'],
    ['0x1.01f4f8958c1c6p+0', '0x1.e1d4eb5edc6b3p-55'],
    ['0x1.020025a8f6a35p+0', '-0x1.afb99946ee3fp-54'],
    ['0x1.020b533856324p+0', '-0x1.8f06d8a148a32p-54'],
    ['0x1.02168143b0281p+0', '-0x1.2bf310fc54eb6p-55'],
    ['0x1.0221afcb09e3ep+0', '-0x1.c95a035eb4175p-54'],
    ['0x1.022cdece68c4fp+0', '-0x1.491793e46834dp-54'],
    ['0x1.02380e4dd22adp+0', '-0x1.3e8d0d9c49091p-56'],
    ['0x1.02433e494b755p+0', '-0x1.314aa16278aa3p-54'],
    ['0x1.024e6ec0da046p+0', '0x1.48daf888e9651p-55'],
    ['0x1.02599fb483385p+0', '0x1.56dc8046821f4p-55'],
    ['0x1.0264d1244c719p+0', '0x1.45b42356b9d47p-54'],
    ['0x1.027003103b10ep+0', '-0x1.082ef51b61d7ep-56'],
    ['0x1.027b357854772p+0', '0x1.2106ed0920a34p-56'],
    ['0x1.0286685c9e059p+0', '-0x1.fd4cf26ea5d0fp-54'],
    ['0x1.02919bbd1d1d8p+0', '-0x1.09f8775e78084p-54'],
    ['0x1.029ccf99d720ap+0', '0x1.64cbba902ca27p-58'],
    ['0x1.02a803f2d170dp+0', '0x1.4383ef231d207p-54'],
    ['0x1.02b338c811703p+0', '0x1.4a47a505b3a47p-54'],
    ['0x1.02be6e199c811p+0', '0x1.e47120223467fp-54']
  ]);

  /**
   * @type {ReadonlyArray<number>} The coefficients of degrees 3 to 8 of a
   * polynomial made by Sollya for `log(1 + x) - x + x ** 2 / 2` over
   * `[-0.0040283203125, 0.0040283203125]`, with absolute error less than
   * `2 ** -81.63`; the relative error of `x - x ** 2 / 2 + P(x)` with respect
   * to `log(1 + x)` is less than `2 ** -72.423` (`P_1`).
   */
  static #P_1 = FloatBits.fromHexTable([
    '0x1.5555555555558p-2', '-0x1.0000000000003p-2', '0x1.999999981f535p-3',
    '-0x1.55555553d1eb4p-3', '0x1.2494526fd4a06p-3', '-0x1.0001f0c80e8cep-3'
  ]);

  /**
   * @type {ReadonlyArray<number>} The coefficients of degrees 0 to 4 of a
   * polynomial made by Sollya for `exp(x)` over
   * `[-2 ** -12.905, 2 ** -12.905]`, with absolute error less than
   * `2 ** -74.34` (`Q_1`).
   */
  static #Q_1 = FloatBits.fromHexTable([
    '0x1p0', '0x1p0', '0x1p-1', '0x1.5555555997996p-3', '0x1.5555555849d8dp-5'
  ]);

  /**
   * Computes the first phase of a power (see the class).
   *
   * @param {number} x The base, positive and finite.
   * @param {number} y The exponent, finite and not zero.
   * @param {number} s The sign of the result, `1.0` or `-1.0`.
   * @returns {?number} The power, correctly rounded, or `null` if it is not
   *   known here.
   */
  static powElseNull(x, y, s) {
    return new PowFastPath().#powElseNull(x, y, s);
  }

  /**
   * Rounds a finite `number` to the nearest integer, ties to even, keeping
   * the sign of a zero: `roundeven_finite()`. `Math.round()` rounds a tie
   * toward positive infinity, and a tie which it rounds to an odd integer
   * goes instead to the even one below it.
   *
   * @param {number} x The number.
   * @returns {number} The integer.
   */
  static #roundEven(x) {
    const r = Math.round(x);

    return (((r - x) === 0.5) && ((r % 2) !== 0)) ? (r - 1) : r;
  }

  static {
    Object.freeze(this);
  }
}
