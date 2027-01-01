import { FloatBits } from '#p/FloatBits';

/**
 * The fused multiply-add of binary64 `number`s, which ECMAScript lacks:
 * `a * b + c` with the one rounding of IEEE 754's `fusedMultiplyAdd`, to
 * nearest, ties to even, on every input. It is for the power function, whose
 * algorithm and its proof are written in terms of that operation, so that
 * each use of it here gives exactly what the operation gives.
 *
 * Within a range of magnitudes which covers almost all of what the power
 * function computes (see {@link #fma}), the product is split exactly into two
 * `number`s by `Two-Product`, as Jonathan Richard Shewchuk's "Adaptive
 * Precision Floating-Point Arithmetic and Fast Robust Geometric Predicates"
 * (Discrete & Computational Geometry 18(3), 1997) states it in Theorem 18, a
 * method which Dekker attributes to G. W. Veltkamp, with the `Split` of its
 * Theorem 17, which Dekker first proved; and the sum is rounded once as by
 * Sylvie Boldo and Guillaume Melquiond's emulation of the fused multiply-add,
 * Algorithm 1 of "Emulation of a FMA and correctly-rounded sums: proved
 * algorithms using rounding to odd" (IEEE Transactions on Computers 57(4),
 * 2008), whose Theorem 4 (proved in Coq) gives the correctly rounded result
 * wherever the error of the product is representable, with its rounding to odd
 * replaced by a test for the one case in which it matters (see
 * {@link #roundSum}). Outside that range, the result is computed exactly with
 * `bigint`s, and then rounded.
 */
export class FloatFma {
  //
  // Static members
  //

  /**
   * @type {number} The least magnitude of a factor computed in `number`s:
   * the splitting of a normal `number` is exact.
   */
  static #FACTOR_MIN = FloatBits.pow2(-1000);

  /**
   * @type {number} The greatest magnitude of a factor computed in `number`s:
   * the splitting does not overflow, as `(2 ** 27 + 1) * 2 ** 995` is less
   * than `2 ** 1023`.
   */
  static #FACTOR_MAX = FloatBits.pow2(995);

  /**
   * @type {number} The least magnitude of a product computed in `number`s:
   * each part which the product's splitting forms, if not zero, is a
   * multiple of the product of the factors' units in the last place, so at
   * least `2 ** -1006`, and none is subnormal.
   */
  static #PRODUCT_MIN = FloatBits.pow2(-900);

  /**
   * @type {number} The greatest magnitude of a product, and of an addend,
   * computed in `number`s, so that no sum overflows.
   */
  static #SUM_MAX = FloatBits.pow2(1000);

  /**
   * @type {number} The splitter of `Split` for 53 bits, `2 ** 27 + 1`.
   */
  static #SPLITTER = 134217729;

  /**
   * Computes `a * b + c` rounded once, to nearest, ties to even, as IEEE
   * 754's `fusedMultiplyAdd` gives it.
   *
   * It is computed in `number`s where each factor's magnitude is from
   * `2 ** -1000` to `2 ** 995`, the product's from `2 ** -900` to
   * `2 ** 1000`, and the addend's at most `2 ** 1000`: there the splitting of
   * each factor, and of their product, is exact, with no part subnormal and
   * no sum overflowing, which are the conditions of the two theorems. Any
   * other input is computed exactly with `bigint`s.
   *
   * @param {number} a The first factor.
   * @param {number} b The second factor.
   * @param {number} c The addend.
   * @returns {number} The result.
   */
  static fma(a, b, c) {
    const uh = a * b;

    if (!(FloatFma.#isSplittable(a, b, uh)
        && (Math.abs(c) <= FloatFma.#SUM_MAX))) {
      return FloatFma.#exactFma(a, b, c);
    }

    const ul = FloatFma.#productError(a, b, uh);

    // `(th, tl) = ExactAdd(c, uh)`, Knuth's two-sum, as CORE-MATH's `two_sum()`
    // in `pow.h` computes it (MIT; see `FloatPow`).
    const th = c + uh;
    const cp = th - uh;
    const up = th - cp;
    const tl = (c - cp) + (uh - up);

    return FloatFma.#roundSum(th, tl, ul);
  }

  /**
   * Computes the low part of the exact product of two `number`s, given its
   * high part: `a * b - hi` rounded once, as `fma(a, b, -hi)` gives it, which
   * is the exact difference where that is representable.
   *
   * @param {number} a The first factor.
   * @param {number} b The second factor.
   * @param {number} hi The product, `a * b`.
   * @returns {number} The low part.
   */
  static mulLow(a, b, hi) {
    if (!FloatFma.#isSplittable(a, b, hi)) {
      return FloatFma.#exactFma(a, b, -hi);
    }

    const low = FloatFma.#productError(a, b, hi);

    // An exact product's low part is `+0.0`, as rounding the sum of a
    // `number` and its negation to nearest gives it.
    return (low === 0) ? 0 : low;
  }

  /**
   * Splits a finite `number` into its integer significand and exponent.
   *
   * @param {number} x The number, not negative.
   * @returns {[bigint, number]} The significand `m` and exponent `e`, with
   *   `x = m * 2 ** e`.
   */
  static #decompose(x) {
    const bits     = FloatBits.bits(x);
    const exponent = Number(bits >> 52n);
    const fraction = bits & 0xf_ffff_ffff_ffffn;

    return (exponent === 0)
      ? [fraction, -1074]
      : [fraction | 0x10_0000_0000_0000n, exponent - 1075];
  }

  /**
   * Computes `a * b + c` rounded once, by computing it exactly with `bigint`s
   * and then rounding it, for any input.
   *
   * @param {number} a The first factor.
   * @param {number} b The second factor.
   * @param {number} c The addend.
   * @returns {number} The result.
   */
  static #exactFma(a, b, c) {
    if (!(Number.isFinite(a) && Number.isFinite(b))) {
      // An infinite or `nan` product.
      return (a * b) + c;
    } else if (!Number.isFinite(c)) {
      return c;
    } else if ((a === 0) || (b === 0)) {
      // The product is exact, and the sum's one rounding gives the zeros'
      // signs as IEEE 754 does.
      return (a * b) + c;
    } else if (c === 0) {
      // The exact sum is the product, which is not zero.
      return a * b;
    }

    const [ma, ea] = FloatFma.#decompose(Math.abs(a));
    const [mb, eb] = FloatFma.#decompose(Math.abs(b));
    const [mc, ec] = FloatFma.#decompose(Math.abs(c));
    const ep       = ea + eb;
    const e        = Math.min(ep, ec);
    const product  = (ma * mb) << BigInt(ep - e);
    const addend   = mc << BigInt(ec - e);
    const sum      = (((a < 0) !== (b < 0)) ? -product : product)
      + ((c < 0) ? -addend : addend);

    return FloatFma.#roundToNumber(sum, e);
  }

  /**
   * Indicates whether the product of two `number`s can be split exactly in
   * `number`s (see {@link #fma}).
   *
   * @param {number} a The first factor.
   * @param {number} b The second factor.
   * @param {number} product The product, `a * b`.
   * @returns {boolean} Whether it can.
   */
  static #isSplittable(a, b, product) {
    const absA       = Math.abs(a);
    const absB       = Math.abs(b);
    const absProduct = Math.abs(product);

    return (absA >= FloatFma.#FACTOR_MIN) && (absA <= FloatFma.#FACTOR_MAX)
      && (absB >= FloatFma.#FACTOR_MIN) && (absB <= FloatFma.#FACTOR_MAX)
      && (absProduct >= FloatFma.#PRODUCT_MIN)
      && (absProduct <= FloatFma.#SUM_MAX);
  }

  /**
   * Computes the error of a product, exactly: Shewchuk's `Two-Product`, given
   * its first result.
   *
   * @param {number} a The first factor.
   * @param {number} b The second factor.
   * @param {number} x The product, `a * b`.
   * @returns {number} The error, `a * b - x`, exactly.
   */
  static #productError(a, b, x) {
    // `Split(a, 27)` and `Split(b, 27)`.
    const splitter = FloatFma.#SPLITTER;
    const ac       = splitter * a;
    const aBig     = ac - a;
    const aHi      = ac - aBig;
    const aLo      = a - aHi;
    const bc       = splitter * b;
    const bBig     = bc - b;
    const bHi      = bc - bBig;
    const bLo      = b - bHi;

    const err1 = x - (aHi * bHi);
    const err2 = err1 - (aLo * bHi);
    const err3 = err2 - (aHi * bLo);

    return (aLo * bLo) - err3;
  }

  /**
   * Rounds `th + tl + ul` once, to nearest, ties to even, where `th` and
   * `tl` are the sum and its error of `c + uh`, and `ul` the error of the
   * product `uh`: the last two steps of Boldo and Melquiond's Algorithm 1,
   * `v = odd(tl + ul)` and `z = th + v`, without the rounding to odd.
   *
   * Let `s` be `tl + ul` rounded to nearest, and `e` its exact error. Where
   * `e` is zero, the sum is exactly `th + s`. Otherwise:
   *
   * * Neither `tl` nor `ul` is zero, since a sum with a zero is exact; so
   *   `c + uh` is not exact. And `s` is normal, since a sum which rounds to a
   *   subnormal `number` is exact.
   * * `2 * |th| >= |uh|`, as the proof of Theorem 4 has it: otherwise `c` and
   *   `uh` would have opposite signs, with `|uh| / 2 <= |c| <= 2 * |uh|`, and
   *   `c + uh` would be exact, by Sterbenz's lemma. So `|th| >= 2 ** -901`,
   *   since `|uh| >= 2 ** -900` here, and `th` is normal.
   * * `|tl| <= 2 ** -53 * |th|` and `|ul| <= 2 ** -53 * |uh|`, each the error
   *   of a rounding to nearest, so, with the bound above,
   *   `|tl + ul| <= 3 * 2 ** -53 * |th|`, within the proof's bound
   *   `2 ** -51 * |th|`, which, being a `number`, bounds `|s|` too.
   * * Let `P` be the power of two with `P <= |th| < 2 * P`. Then
   *   `|s| < 2 ** -50 * P`, so that `s`'s unit in the last place, `u`, is at
   *   most `2 ** -103 * P`; and `|th + s| > P / 2`, so that every point
   *   halfway between two `number`s near `th + s` is an integer multiple of
   *   `2 ** -54 * P`, and so of `u`. `th`, a multiple of `2 ** -52 * P`, and
   *   `s` are multiples of `u` too, and so is `th + s`; and
   *   `0 < |e| <= u / 2`.
   *
   * So a halfway point is either `th + s` itself or at least `u` from it,
   * and `th + s + e` rounds as `th + s` does, unless `th + s` is such a
   * point, in which case it rounds to the `number` on the side of `e`. That
   * is what the rounding to odd ensures in the algorithm; here, where
   * `th + s` rounds to `z` with exact error `d`, it is halfway exactly where
   * `z + 2 * d` is the `number` next to `z`.
   *
   * @param {number} th The high part of the sum.
   * @param {number} tl The low part of the sum.
   * @param {number} ul The low part of the product.
   * @returns {number} The sum, rounded once.
   */
  static #roundSum(th, tl, ul) {
    // `(s, e) = TwoSum(tl, ul)`.
    const s  = tl + ul;
    const tp = s - ul;
    const up = s - tp;
    const e  = (tl - tp) + (ul - up);
    const z  = th + s;

    if (e === 0) {
      return z;
    }

    // `(z, d) = TwoSum(th, s)`.
    const sp = z - s;
    const hp = z - sp;
    const d  = (th - sp) + (s - hp);

    // Where `|d|` is less than half the spacing, `z + 2 * d` rounds to `z` or
    // to the `number` next to it, neither of which is `2 * d` from `z`.
    if ((d === 0) || (((z + (2 * d)) - z) !== (2 * d))) {
      return z;
    }

    return ((d > 0) === (e > 0)) ? (z + (2 * d)) : z;
  }

  /**
   * Rounds `m * 2 ** e` to the nearest `number`, ties to even, with IEEE
   * 754's overflow to an infinity and gradual underflow.
   *
   * @param {bigint} m The significand.
   * @param {number} e The exponent.
   * @returns {number} The rounded value.
   */
  static #roundToNumber(m, e) {
    if (m === 0n) {
      // The exact sum of a product and an addend which cancel.
      return 0;
    }

    const negative  = m < 0n;
    const magnitude = negative ? -m : m;
    const top       = magnitude.toString(2).length - 1 + e;
    const quantum   = Math.max(top - 52, -1074);
    let   result;

    if (top > 1023) {
      result = Infinity;
    } else if (quantum <= e) {
      // Exact: there are at most 53 significant bits.
      result = Number(magnitude) * FloatBits.pow2(e);
    } else {
      const shift = BigInt(quantum - e);
      const half  = 1n << (shift - 1n);
      let   kept  = magnitude >> shift;
      const rest  = magnitude - (kept << shift);

      if ((rest > half) || ((rest === half) && ((kept & 1n) === 1n))) {
        kept++;
      }

      // Overflows to an infinity if rounding carried past the greatest
      // finite `number`.
      result = Number(kept) * FloatBits.pow2(quantum);
    }

    return negative ? -result : result;
  }

  static {
    Object.freeze(this);
  }
}
