//! Correctly rounded binary64 power (`x ** y`), with ECMA-262 special cases.
//!
//! Ported from CORE-MATH's correctly rounded `pow` for binary64, `cr_pow()`,
//! in `src/binary64/pow/` (`pow.c`, `pow.h`, `dint.h`, and `qint.h`) at commit
//! `2ce8a3cef5a8403648c8651010e3e2d6927fc8e9` (2026-12-20), by Tom Hubrecht
//! and Paul Zimmermann, copyright CERN and Inria, MIT license (see
//! `flan-util/README.md`).
//!
//! Special cases follow ECMA-262 `Number::exponentiate`, which differs from
//! IEEE 754 `pow` on three inputs: `1.0 ** NaN`, `1.0 ** (±Infinity)`, and
//! `(-1.0) ** (±Infinity)` all produce `NaN`.

mod dint;
mod fast_path;
mod qint;
mod tables;

use core::cmp::Ordering;

use dint::Dint;
use qint::Qint;
use tables::{
    INVERSE_2_1, INVERSE_2_2, INVERSE_3_1, INVERSE_3_2, LOG_INV_2_1, LOG_INV_2_2, LOG_INV_3_1,
    LOG_INV_3_2, P_2, P_3, Q_2, Q_3, T1_2, T1_3, T2_2, T2_3,
};

/// `2^53`.
const TWO_53: f64 = 9_007_199_254_740_992.0;

/// For `1 <= y <= 33`, the greatest odd `m` such that `m^y` fits in 53 bits
/// (`xmax`).
const XMAX: [u64; 34] = [
    0,
    0xffff_ffff_ffff_ffff,
    94_906_265,
    208_063,
    9_741,
    1_551,
    455,
    189,
    97,
    59,
    39,
    27,
    21,
    15,
    13,
    11,
    9,
    7,
    7,
    5,
    5,
    5,
    5,
    4,
    3,
    3,
    3,
    3,
    3,
    3,
    3,
    3,
    3,
    3,
];

/// Exact power of two `2^k` for `-1074 <= k <= 1023`.
#[inline]
pub(super) fn pow2_f64(k: i32) -> f64 {
    if k >= -1022 {
        f64::from_bits(((k + 1023) as u64) << 52)
    } else {
        f64::from_bits(1u64 << ((k + 1074) as u32))
    }
}

/// Returns whether a finite `f64` is an integer.
#[inline]
fn is_integer(y: f64) -> bool {
    y.is_finite() && y.trunc() == y
}

/// Returns whether a finite `f64` is an odd integer.
#[inline]
fn is_odd_integer(y: f64) -> bool {
    is_integer(y) && y.abs() < TWO_53 && (y % 2.0) != 0.0
}

/// Computes `x ** y`, correctly rounded to nearest `f64`, ties to even, with
/// ECMA-262 `Number::exponentiate` special cases.
pub fn float_pow(x: f64, y: f64) -> f64 {
    // ECMA-262 `Number::exponentiate` special cases, in specification order.
    if y.is_nan() {
        return f64::NAN;
    }
    if y == 0.0 {
        return 1.0;
    }
    if x.is_nan() {
        return f64::NAN;
    }
    if x == f64::INFINITY {
        return if y > 0.0 { f64::INFINITY } else { 0.0 };
    }
    if x == f64::NEG_INFINITY {
        if y > 0.0 {
            return if is_odd_integer(y) {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            };
        }
        return if is_odd_integer(y) { -0.0 } else { 0.0 };
    }
    if x == 0.0 {
        if x.is_sign_positive() {
            return if y > 0.0 { 0.0 } else { f64::INFINITY };
        }
        if y > 0.0 {
            return if is_odd_integer(y) { -0.0 } else { 0.0 };
        }
        return if is_odd_integer(y) {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    if y.is_infinite() {
        let abs_x = x.abs();
        if abs_x == 1.0 {
            return f64::NAN;
        }
        return if (abs_x > 1.0) == (y > 0.0) {
            f64::INFINITY
        } else {
            0.0
        };
    }
    if x < 0.0 && !is_integer(y) {
        return f64::NAN;
    }

    cr_pow(x, y)
}

/// Core-math `cr_pow()` for finite nonzero `x` and `y` (negative `x` only when
/// `y` is an integer).
fn cr_pow(mut x: f64, y: f64) -> f64 {
    let x0 = x;
    let mut s = 1.0f64;

    if x < 0.0 {
        let odd = y.abs() < TWO_53 && (y % 2.0) != 0.0;
        s = if odd { -1.0 } else { 1.0 };
        x = -x;
    }

    // Phase 1: double-double fast path.
    if let Some(fast) = fast_path::pow_else_none(x, y, s) {
        return fast;
    }

    let exact = is_exact(x, y);

    // Easy cases.
    if y == 1.0 {
        return s * x;
    }
    if y == 2.0 {
        return x * x;
    }
    if y == 0.5 {
        return x.sqrt();
    }

    // Phase 2: 128-bit significands (`Dint`).
    let big_x = Dint::from_f64(x);
    let big_y = Dint::from_f64(y);
    let mut big_r = log2(big_x).mul21(big_y);
    big_r = exp2(big_r);

    if big_r.ex < -1075 {
        return 0.5 * (s * pow2_f64(-1074));
    }

    let rd = if big_r.ex < -1022 {
        let ex = -(1022 + big_r.ex) as u32;
        let m = (big_r.lo >> (10 + ex)) | (big_r.hi << (54 - ex));
        m.wrapping_add(14) > 28
    } else {
        let lo = (big_r.lo >> 10) | (big_r.hi << 54);
        lo.wrapping_add(28) > 56
    };

    big_r = Dint::new(big_r.hi, big_r.lo, big_r.ex, u8::from(s == -1.0));
    if rd {
        return big_r.to_f64();
    }

    // Exact or halfway rounding boundary cases.
    if let Some(exact_pow) = exact_pow_else_none(x0, y, big_r, exact) {
        return exact_pow;
    }

    // Phase 3: 256-bit significands (`Qint`).
    let q_x = Qint::from_f64(x);
    let q_y = Qint::from_f64(y);
    let q_r = log3(q_x).mul41(q_y);

    if q_r.ex >= 10 {
        return if q_r.sgn == 0 {
            pow2_f64(1023) + pow2_f64(1023)
        } else {
            pow2_f64(-1074) * 0.5
        };
    }

    let mut q_z = exp3(q_r);

    let r1 = (q_z.hh() << 54) | (q_z.hl() >> 10);
    let r2 = (q_z.hl() << 54) | (q_z.lh() >> 10);
    let r3 = (q_z.lh() << 54) | (q_z.ll() >> 10);

    if !((r1 == 0 && r2 == 0 && r3 <= 60)
        || (r1 == u64::MAX && r2 == u64::MAX && r3.wrapping_add(120) <= 60))
    {
        q_z = Qint::new(q_z.rh, q_z.rl & !0x3ffu128, q_z.ex, u8::from(s == -1.0));
        return q_z.to_f64();
    }

    // Very near `1.0`.
    if q_r.ex < -56 {
        return if q_r.sgn == 0 {
            1.0 + pow2_f64(-100)
        } else {
            1.0 - pow2_f64(-100)
        };
    }

    unreachable!("power not decided by its third phase: {x0} ** {y}");
}

/// Splits a finite nonzero `f64` into `(e, m)` with `|x| = 2^e * m` and `m`
/// odd (`extract()`).
fn extract(x: f64) -> (i32, u64) {
    let bits = x.to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32;
    let mut m = (bits & 0x000f_ffff_ffff_ffff)
        + if exponent != 0 {
            0x0010_0000_0000_0000
        } else {
            0
        };
    let t = m.trailing_zeros();
    m >>= t;
    (exponent + t as i32 - (0x433 - i32::from(exponent == 0)), m)
}

/// Splits a finite nonzero `f64` into `(m, e)` with `|x| = m * 2^e` and `m`
/// odd, as `is_exact()` does.
fn odd_times_pow2(x: f64) -> (u64, i32) {
    let bits = x.to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32;
    let mut m = bits & 0x000f_ffff_ffff_ffff;
    let mut e = exponent - 0x433;
    if e >= -1074 {
        m |= 0x0010_0000_0000_0000;
    } else {
        e += 1;
    }
    let t = m.trailing_zeros();
    (m >> t, e + t as i32)
}

/// Multiplies `x` by `2^e` in two steps (`pow2()`).
fn pow2_scale(mut x: f64, e: i32) -> f64 {
    if (e & 1) != 0 {
        x *= 2.0;
    }
    let half = f64::from_bits(((((e >> 1) + 0x3ff) & 0x7ff) as u64) << 52);
    (x * half) * half
}

/// Indicates whether `x ** y` (with `x > 0`) is exact in binary64
/// (`is_exact()`).
fn is_exact(x: f64, y: f64) -> bool {
    if x == 1.0 {
        return true;
    }
    if (y.to_bits() & 0x03ff_ffff_ffff) != 0 {
        return false;
    }

    let (mut m, mut e) = odd_times_pow2(x);

    if y >= 0.0 && is_integer(y) {
        if y == 0.0 || y == 1.0 {
            return true;
        }
        if m == 1 {
            if y > 1074.0 {
                return false;
            }
            let yi = y as i32;
            let ey = yi * e;
            return (-1074..1024).contains(&ey);
        }
        if y > 33.0 {
            return false;
        }
        let yu = y as usize;
        if m > XMAX[yu] {
            return false;
        }

        let my = m.pow(yu as u32);
        let t = (64 - my.leading_zeros()) as i32;
        let ez = (e * yu as i32) + t;
        if ez <= -1074 || 1024 < ez {
            return false;
        }
        return (e * yu as i32) >= -1074;
    }

    let (n, mut f) = odd_times_pow2(y);

    if y < 0.0 {
        if m != 1 {
            return false;
        }
        let ez: i64 = if f >= 0 {
            if f < 12 {
                (n as i64)
                    .wrapping_neg()
                    .wrapping_mul(e as i64)
                    .wrapping_shl(f as u32)
            } else {
                1024
            }
        } else {
            if (-f) as u32 > (e.unsigned_abs() as u64).trailing_zeros() {
                return false;
            }
            ((-e >> (-f) as u32) as i64).wrapping_mul(n as i64)
        };
        return (-1074..1024).contains(&ez);
    }

    while f != 0 {
        f += 1;
        if (e & 1) != 0 {
            return false;
        }
        e /= 2;

        let dm = m as f64;
        let root = dm.sqrt().round();
        if (root * root) != dm {
            return false;
        }
        m = root as u64;
    }

    if m > 1 && (n > 33 || m > XMAX[n as usize]) {
        return false;
    }

    let my = m.pow(n as u32);
    let t = (64 - my.leading_zeros()) as i32;
    let en = e * n as i32;
    en >= -1074 && (en + t) <= 1024
}

/// Computes `x ** y` exactly when it is an exact binary64 or halfway case
/// (`exact_pow()`).
fn exact_pow_else_none(x: f64, y: f64, z: Dint, exact: bool) -> Option<f64> {
    let s = if z.sgn != 0 { -1.0 } else { 1.0 };
    let (e, m) = extract(x);

    if m == 1 {
        let g = (e as f64) * y;
        if !is_integer(g) {
            return None;
        }
        if g <= -1075.0 {
            return Some(s * pow2_f64(-1074) * 0.5);
        }
        if g >= 1024.0 {
            return Some((s * pow2_f64(1023)) + (s * pow2_f64(1023)));
        }
        return Some(pow2_scale(if z.sgn != 0 { -1.0 } else { 1.0 }, g as i32));
    }

    if !(0.0..=34.0).contains(&y) {
        return None;
    }

    let (f, n) = extract(y);
    if n > 34 || f < -5 {
        return None;
    }

    if f < 0 {
        let neg_f = (-f) as u32;
        if (e & ((1i32 << neg_f) - 1)) != 0 {
            return None;
        }
        let g = (e >> neg_f) * (n as i32);

        let big_g = z.ex - 53;
        let k = (z.hi >> 10) + ((z.hi >> 9) & 1);

        if !exact {
            let cnt = k.leading_zeros();
            let mut d = Dint::new(k << cnt, 0, big_g + 63 - cnt as i32, 1 - z.sgn);
            d = z.add(d);
            d = Dint::new(d.hi, d.lo, d.ex + 116, d.sgn);
            if d.compare_abs(z) != Ordering::Less {
                return None;
            }
        }

        if big_g > g {
            return None;
        }

        let shift = (g - big_g) as u32;
        if shift >= 64 {
            return None;
        }
        let mask = u64::MAX >> (63 - shift);
        if (k & mask) == (1u64 << shift) {
            let mag = (k >> shift) as f64;
            return Some(pow2_scale(mag * s, g));
        }

        return None;
    }

    // Integer `y` from `2` to `34`.
    let mut t = n << (f as u32);
    let mut k = 1u128;
    let mut power = m as u128;

    while t != 0 {
        if (t & 1) != 0 {
            k *= power;
            if k >= (1u128 << 63) {
                return None;
            }
        }
        t >>= 1;
        if t != 0 {
            power *= power;
            if power >= (1u128 << 64) {
                return None;
            }
        }
    }

    if (k >> 54) != 0 {
        return None;
    }

    Some(pow2_scale((k as f64) * s, e * (n << (f as u32)) as i32))
}

/// Phase-2 `log(x)` (`log_2()`).
fn log2(x: Dint) -> Dint {
    let mut big_e = x.ex;
    let i = if x.hi > 0xb504_f333_f9de_6484 {
        big_e += 1;
        (x.hi >> 57) as usize
    } else {
        (x.hi >> 56) as usize
    };

    let xr = Dint::new(x.hi, x.lo, x.ex - big_e, x.sgn);
    let mut z = xr.mul11(INVERSE_2_1[i - 90]);
    let j = (z.hi >> (50 - z.ex) as u32) as usize;
    z = z.mul11(INVERSE_2_2[j - 8128]);
    z = Dint::M_ONE.add(z);

    let r = Dint::LOG2.mul_int(big_e as i64);
    let mut p = p2(z);
    p = LOG_INV_2_2[j - 8128].add(p);
    p = LOG_INV_2_1[i - 90].add(p);
    p.add(r)
}

/// Phase-2 polynomial `p_2(z)` for `log(1 + z)`.
fn p2(z: Dint) -> Dint {
    let mut r = z.mul11(P_2[0]);
    r = P_2[1].add11(r);
    r = z.mul11(r);
    r = P_2[2].add11(r);
    r = z.mul11(r);
    r = P_2[3].add11(r);
    r = z.mul11(r);
    r = P_2[4].add(r);
    r = r.mul21(z);
    r = P_2[5].add(r);
    r = r.mul21(z);
    r = P_2[6].add(r);
    r = r.mul21(z);
    r = P_2[7].add(r);
    r = r.mul21(z);
    r = P_2[8].add(r);
    r.mul21(z)
}

/// Phase-2 `exp(x)` (`exp_2()`).
fn exp2(x: Dint) -> Dint {
    if x.ex >= 10 {
        return Dint::new(x.hi, x.lo, if x.sgn == 1 { -1076 } else { 1025 }, 0);
    }

    let big_k = x.mul11(Dint::LOG2_INV);
    let k = big_k.to_integer();
    let k_log2 = Dint::LOG2.mul_int(k);
    let y = x.add(Dint::new(
        k_log2.hi,
        k_log2.lo,
        k_log2.ex - 12,
        1 - k_log2.sgn,
    ));

    let big_m = (k >> 12) as i32;
    let i2 = ((k >> 6) & 0x3f) as usize;
    let i1 = (k & 0x3f) as usize;

    let mut r = q2(y);
    r = T1_2[i2].mul(r);
    r = T2_2[i1].mul(r);
    Dint::new(r.hi, r.lo, r.ex + big_m, r.sgn)
}

/// Phase-2 polynomial `q_2(y)` for `exp(y)`.
fn q2(y: Dint) -> Dint {
    let mut r = y.mul11(Q_2[0]);
    r = Q_2[1].add11(r);
    r = y.mul11(r);
    r = Q_2[2].add11(r);
    r = y.mul11(r);
    r = Q_2[3].add(r);
    r = y.mul(r);
    r = Q_2[4].add(r);
    r = y.mul(r);
    r = Q_2[5].add(r);
    r = y.mul(r);
    r = Q_2[6].add(r);
    r = y.mul(r);
    Q_2[7].add(r)
}

/// Phase-3 `log(x)` (`log_3()`).
fn log3(x: Qint) -> Qint {
    let mut big_e = x.ex;
    let i = if x.hh() > 0xb504_f333_f9de_6484 {
        big_e += 1;
        (x.hh() >> 57) as usize
    } else {
        (x.hh() >> 56) as usize
    };

    let xr = Qint::new(x.rh, x.rl, x.ex - big_e, x.sgn);
    let mut z = xr.mul(INVERSE_3_1[i - 90]);
    let j = (z.hh() >> (50 - z.ex) as u32) as usize;
    z = z.mul(INVERSE_3_2[j - 8128]);
    z = Qint::M_ONE.add(z);

    let r = Qint::LOG2.mul_int(big_e as i64);
    let mut p = p3(z);
    p = LOG_INV_3_2[j - 8128].add(p);
    p = LOG_INV_3_1[i - 90].add(p);
    p.add(r)
}

/// Phase-3 polynomial `p_3(z)` for `log(1 + z)`.
fn p3(z: Qint) -> Qint {
    let mut r = P_3[0].mul11(z);
    r = P_3[1].add22(r);

    for coeff in &P_3[2..4] {
        r = r.mul11(z);
        r = coeff.add22(r);
    }
    for coeff in &P_3[4..8] {
        r = r.mul21(z);
        r = coeff.add22(r);
    }
    for coeff in &P_3[8..14] {
        r = r.mul31(z);
        r = coeff.add(r);
    }
    for coeff in &P_3[14..18] {
        r = r.mul41(z);
        r = coeff.add(r);
    }

    r.mul41(z)
}

/// Phase-3 `exp(x)` (`exp_3()`).
fn exp3(x: Qint) -> Qint {
    let big_k = x.mul11(Qint::LOG2_INV);
    let k = big_k.to_integer();
    let k_log2 = Qint::LOG2.mul_int(k);
    let y = x.add(Qint::new(
        k_log2.rh,
        k_log2.rl,
        k_log2.ex - 12,
        1 - k_log2.sgn,
    ));

    let big_m = (k >> 12) as i32;
    let i2 = ((k >> 6) & 0x3f) as usize;
    let i1 = (k & 0x3f) as usize;

    let mut r = q3(y);
    r = T1_3[i2].mul(r);
    r = T2_3[i1].mul(r);
    Qint::new(r.rh, r.rl, r.ex + big_m, r.sgn)
}

/// Phase-3 polynomial `q_3(y)` for `exp(y)`.
fn q3(y: Qint) -> Qint {
    let mut r = y.mul11(Q_3[0]);
    r = Q_3[1].add22(r);

    for coeff in &Q_3[2..7] {
        r = y.mul22(r);
        r = coeff.add22(r);
    }
    for coeff in &Q_3[7..12] {
        r = y.mul33(r);
        r = coeff.add(r);
    }
    for coeff in &Q_3[12..15] {
        r = y.mul(r);
        r = coeff.add(r);
    }

    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_same_f64(x: f64, y: f64, actual: f64, expected: f64) {
        if expected.is_nan() {
            assert!(
                actual.is_nan(),
                "{x} ** {y}: expected NaN, got {actual} (bits {:#018x})",
                actual.to_bits()
            );
        } else {
            assert_eq!(
                actual.to_bits(),
                expected.to_bits(),
                "{x} ** {y}: expected {expected} ({:#018x}), got {actual} ({:#018x})",
                expected.to_bits(),
                actual.to_bits()
            );
        }
    }

    #[test]
    fn special_cases() {
        let cases: &[(f64, f64, f64)] = &[
            (1.0, f64::NAN, f64::NAN),
            (1.0, f64::INFINITY, f64::NAN),
            (-1.0, f64::NEG_INFINITY, f64::NAN),
            (f64::NAN, 0.0, 1.0),
            (f64::NAN, -0.0, 1.0),
            (f64::INFINITY, -0.0, 1.0),
            (f64::NAN, 1.0, f64::NAN),
            (f64::INFINITY, 0.5, f64::INFINITY),
            (f64::INFINITY, -0.5, 0.0),
            (f64::NEG_INFINITY, 3.0, f64::NEG_INFINITY),
            (f64::NEG_INFINITY, 2.0, f64::INFINITY),
            (f64::NEG_INFINITY, -3.0, -0.0),
            (f64::NEG_INFINITY, -0.5, 0.0),
            (0.0, 3.0, 0.0),
            (0.0, -3.0, f64::INFINITY),
            (-0.0, 3.0, -0.0),
            (-0.0, 0.5, 0.0),
            (-0.0, -3.0, f64::NEG_INFINITY),
            (-0.0, -2.0, f64::INFINITY),
            (2.0, f64::INFINITY, f64::INFINITY),
            (-0.5, f64::INFINITY, 0.0),
            (2.0, f64::NEG_INFINITY, 0.0),
            (0.5, f64::NEG_INFINITY, f64::INFINITY),
            (-8.0, 1.0 / 3.0, f64::NAN),
            (-2.0, -1.5, f64::NAN),
        ];
        for &(x, y, expected) in cases {
            assert_same_f64(x, y, float_pow(x, y), expected);
        }
    }

    #[test]
    fn rounding_and_boundary_cases() {
        let cases: &[(f64, f64, f64)] = &[
            (2.0, -1.0, 0.5),
            (4.0, 0.5, 2.0),
            (8.0, 1.0 / 3.0, 2.0),
            (1.7976931348623157e308, 0.5, 1.3407807929942596e+154),
            (15.0, -0.5, 0.25819888974716115),
            (98.5, 1.1, 155.87621567318706),
            (4.5, 17.0, 127236798856.0987),
            (9.0, 17.0, 16677181699666568.0),
            (-9.0, 17.0, -16677181699666568.0),
            (43291044225.0, 1.5, 9007351116674624.0),
            (10.0, 400.0, f64::INFINITY),
            (-10.0, 401.0, f64::NEG_INFINITY),
            (10.0, -400.0, 0.0),
            (-10.0, -401.0, -0.0),
            (2.0, 1024.0, f64::INFINITY),
            (2.0, 1023.9999999999999, 1.7976931348621742e+308),
            (2.0, -1023.5, 7.866824069956793e-309),
            (2.0, -1074.0, 5e-324),
            (2.0, -1075.0, 0.0),
            (-2.0, -1075.0, -0.0),
            (1.0000000000000002, 4503599627370496.0, core::f64::consts::E),
            (0.9999999999999999, -9007199254740992.0, 2.7182818284590455),
            (1.9441891799601, 886.0, 6.642481072103366e+255),
            (1.2731236610317105, 51.0, 223048.89138861696),
            (3.34836298044038, 0.3125, 1.4588484092575893),
            (1988580363009869.0, 0.3125, 60366.32440738044),
        ];
        for &(x, y, expected) in cases {
            assert_same_f64(x, y, float_pow(x, y), expected);
        }
    }

    #[test]
    fn core_math_worst_cases() {
        let cases: &[(f64, f64, f64)] = &[
            (1988580363009869.0, 0.3125, 60366.32440738044),
            (
                4.359503785025154e-152,
                7.963826968997128e-19,
                0.9999999999999998,
            ),
            (
                2.472982660326864e+80,
                -2.9987835221162114e-19,
                0.9999999999999999,
            ),
            (
                3.248537475533521e-231,
                -1.045961352322574e-18,
                1.0000000000000007,
            ),
            (
                6.707320370036153e-151,
                1.123749275120973e-18,
                0.9999999999999997,
            ),
            (
                8.162713189775617e+290,
                8.287111008113941e-19,
                1.0000000000000004,
            ),
            (
                2.7793943509864634e+196,
                -1.595398719878181e-18,
                0.9999999999999993,
            ),
            (
                2.4148760596348687e-139,
                1.2174349367591766e-18,
                0.9999999999999996,
            ),
            (1.4513225982322325e-73, 3.309825714313739e-19, 1.0),
            (
                4.0334877856272135e+247,
                2.920957216068481e-18,
                1.0000000000000016,
            ),
            (
                3.035462301776481e-150,
                -9.674376162413294e-19,
                1.0000000000000004,
            ),
            (
                1.735131446721577e-259,
                -2.049693686000437e-18,
                1.000000000000001,
            ),
            (
                6.906398647918953e+266,
                2.7104168350873205e-18,
                1.0000000000000018,
            ),
            (
                2.955705779797619e-148,
                -1.634128293400164e-18,
                1.0000000000000004,
            ),
            (
                1.9349668008059623e-213,
                1.2467016415382344e-18,
                0.9999999999999993,
            ),
            (
                8.494770165587698e-280,
                1.6413593511945471e-18,
                0.9999999999999989,
            ),
            (
                1.1453505676865657e+258,
                -2.5223735471824017e-18,
                0.9999999999999986,
            ),
            (
                4.136098121018233e+100,
                1.437626924003581e-18,
                1.0000000000000002,
            ),
            (
                2.7243889763097942e-253,
                1.6227094410528373e-18,
                0.999999999999999,
            ),
            (
                2.200792272394005e-218,
                1.6614310616343752e-18,
                0.9999999999999991,
            ),
            (
                5.518279811564282e-288,
                2.0981287023207745e-18,
                0.9999999999999986,
            ),
            (
                1.2711085607342026e+303,
                5.567633715079154e-18,
                1.000000000000004,
            ),
            (
                5.974466442408853e-146,
                -2.3241014466829093e-18,
                1.0000000000000009,
            ),
            (0.9999999999999963, -0.8181818181818155, 1.0000000000000029),
            (1.7031839360032603e-108, 3.0, 5e-324),
            (7.922816251426434e+28, -10.375, 1.4932217896051502e-300),
            (18446744073709552000.0, -15.5625, 1.4932217896051502e-300),
            (18446744073709552000.0, -16.359375, 6.63123685e-316),
            (9.789404318544052e+284, 1.0625, 6.3486083003290725e+302),
            (28257610000.0, 1.75, 1947542738810000000.0),
            (1.4176144918214656e-102, 3.0, 2.8488818125172095e-306),
            (1.0892600852459645e-33, 4.0, 1.407752666700157e-132),
            (2.0198409347174744e+49, 5.0, 3.361908177084258e+246),
            (-4.7295280521365474e-39, 8.0, 2.5034703135725638e-307),
            (6.769288112391425e-126, 2.5, 1.19222300314e-313),
            (-1.2629105101860532e-62, 5.0, -3.21264610548006e-310),
            (0.5011186514041637, 0.8289905866932228, 0.5639668213623856),
            (5.439728023189003e-177, 1.8125, 3.317e-320),
            (-6.289042905705244e-35, 9.0, -1.539079376126789e-308),
            (0.5178151867964931, 10.0, 0.0013859508698140018),
            (0.9722522715716264, 531.0, 3.240643185375738e-7),
            (1.851030660023484, 958.0, 1.5213902962870384e+256),
            (0.8833345451976643, 1423.0, 2.168607695524095e-77),
            (1.2581534348854393, 2096.0, 1.1006305294413622e+209),
            (1.0128770154588338, 3055.0, 94573106990236130.0),
            (1.0003314414104991, 4449.0, 4.368145377946855),
            (0.9182301180293558, 6486.0, 5.054133133990829e-241),
            (0.9294966999082305, 9380.0, 1.4616841148723759e-298),
            (0.9999999999999999, 5e-324, 1.0),
            (2.225073858507201e-308, -2.2250738585072014e-308, 1.0),
        ];
        for &(x, y, expected) in cases {
            assert_same_f64(x, y, float_pow(x, y), expected);
        }
    }

    #[test]
    fn negative_base_parity_signs() {
        assert_same_f64(-3.0, 3.0, float_pow(-3.0, 3.0), -27.0);
        assert_same_f64(-3.0, 4.0, float_pow(-3.0, 4.0), 81.0);
        assert_same_f64(-0.5, -3.0, float_pow(-0.5, -3.0), -8.0);
        assert_same_f64(
            -1.5,
            pow2_f64(53),
            float_pow(-1.5, pow2_f64(53)),
            f64::INFINITY,
        );
        assert_same_f64(
            -1.5,
            pow2_f64(53) + 2.0,
            float_pow(-1.5, pow2_f64(53) + 2.0),
            f64::INFINITY,
        );
        assert_same_f64(-1.5, -pow2_f64(60), float_pow(-1.5, -pow2_f64(60)), 0.0);
        assert_same_f64(-1.0, pow2_f64(60), float_pow(-1.0, pow2_f64(60)), 1.0);
        assert_same_f64(
            -1.0,
            pow2_f64(52) + 1.0,
            float_pow(-1.0, pow2_f64(52) + 1.0),
            -1.0,
        );
    }

    #[test]
    fn exact_roots_and_halfway_cubes() {
        fn round_u128_to_f64(v: u128) -> f64 {
            let bits = 128 - v.leading_zeros();
            if bits <= 53 {
                return v as f64;
            }
            let shift = bits - 53;
            let mut kept = (v >> shift) as u64;
            let half = 1u128 << (shift - 1);
            let rem = v & ((1u128 << shift) - 1);
            if rem > half || (rem == half && (kept & 1) == 1) {
                kept += 1;
            }
            if kept >= (1u64 << 53) {
                ((kept / 2) as f64) * pow2_f64(shift as i32 + 1)
            } else {
                (kept as f64) * pow2_f64(shift as i32)
            }
        }

        for m in (208_065u64..208_265u64).step_by(2) {
            let m2 = (m * m) as f64;
            let m3 = (m as u128) * (m as u128) * (m as u128);
            assert_same_f64(m2, 0.5, float_pow(m2, 0.5), m as f64);
            assert_same_f64(m2, 1.5, float_pow(m2, 1.5), round_u128_to_f64(m3));
        }

        for m in (1u64..200u64).step_by(2) {
            let m4 = (m * m * m * m) as f64;
            let m3 = (m * m * m) as f64;
            assert_same_f64(m4, 0.25, float_pow(m4, 0.25), m as f64);
            assert_same_f64(m4, 0.75, float_pow(m4, 0.75), m3);
        }
    }

    #[test]
    fn matches_js_bit_level_cross_check_fixture() {
        const FIXTURE: &str = include_str!("js_results.txt");
        let mut count = 0usize;
        for (line_no, raw) in FIXTURE.lines().enumerate() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let mut parts = line.split_ascii_whitespace();
            let x_bits = u64::from_str_radix(parts.next().expect("x hex"), 16)
                .unwrap_or_else(|e| panic!("line {}: invalid x hex: {e}", line_no + 1));
            let y_bits = u64::from_str_radix(parts.next().expect("y hex"), 16)
                .unwrap_or_else(|e| panic!("line {}: invalid y hex: {e}", line_no + 1));
            let expected_bits = u64::from_str_radix(parts.next().expect("result hex"), 16)
                .unwrap_or_else(|e| panic!("line {}: invalid result hex: {e}", line_no + 1));
            assert!(
                parts.next().is_none(),
                "line {}: unexpected trailing tokens",
                line_no + 1
            );
            let x = f64::from_bits(x_bits);
            let y = f64::from_bits(y_bits);
            let actual = float_pow(x, y);
            let actual_bits = if actual.is_nan() {
                0x7ff8_0000_0000_0000
            } else {
                actual.to_bits()
            };
            assert_eq!(
                actual_bits,
                expected_bits,
                "line {}: float_pow({x_bits:016x}, {y_bits:016x}) got {actual_bits:016x}, expected {expected_bits:016x}",
                line_no + 1
            );
            count += 1;
        }
        assert!(
            count >= 2000,
            "expected >= 2000 cross-check rows, got {count}"
        );
    }
}
