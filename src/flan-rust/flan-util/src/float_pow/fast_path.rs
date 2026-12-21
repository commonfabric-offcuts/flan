//! First phase of CORE-MATH's `cr_pow()` in binary64 double-double arithmetic.
//!
//! Ported from CORE-MATH `src/binary64/pow/pow.c` (`log_1()`, `p_1()`,
//! `exp_1()`, `q_1()`, and the first phase of `cr_pow()`) and `pow.h`, by Tom
//! Hubrecht and Paul Zimmermann (MIT license; see `flan-util/README.md`).

use super::pow2_f64;
use super::tables::{INVERSE, LOG_INV, P_1, Q_1, T1, T2};

/// Bounds on the first phase's relative error, for `log(x)` without and with
/// cancellation (`err`): `0x1.27p-64` and `0x1.57p-58`.
const ERR: [f64; 2] = [
    f64::from_bits(0x3bf2_7000_0000_0000),
    f64::from_bits(0x3c55_7000_0000_0000),
];

/// `2^12 / log(2)` to 53 bits (`INVLOG2`, `0x1.71547652b82fep+12`).
const INVLOG2: f64 = f64::from_bits(0x40b7_1547_652b_82fe);

/// High part of `log(2)`, a multiple of `2^-42` (`LOG2_H`, `0x1.62e42fefa38p-1`).
const LOG2_H: f64 = f64::from_bits(0x3fe6_2e42_fefa_3800);

/// Low part of `log(2)` (`LOG2_L`, `0x1.ef35793c7673p-45`).
const LOG2_L: f64 = f64::from_bits(0x3d2e_f357_93c7_6730);

/// High part of `log(2) / 2^12` (`LOG2H`, `0x1.62e42fefa39efp-13`).
const LOG2H: f64 = f64::from_bits(0x3f26_2e42_fefa_39ef);

/// Low part of `log(2) / 2^12` (`LOG2L`, `0x1.abc9e3b39803fp-68`).
const LOG2L: f64 = f64::from_bits(0x3bba_bc9e_3b39_803f);

/// `2^-24`.
const TWO_M24: f64 = f64::from_bits(0x3e70_0000_0000_0000);

/// Exponent below which the power underflows surely (`RHO0`, `-0x1.74910ee4e8a27p+9`).
const RHO0: f64 = f64::from_bits(0xc087_4910_ee4e_8a27);

/// Least exponent accepted by the first phase (`RHO1`, `-0x1.483b8cca421afp+9`).
const RHO1: f64 = f64::from_bits(0xc084_83b8_cca4_21af);

/// Greatest exponent accepted by the first phase (`RHO2`, `0x1.62e42e709a95bp+9`).
const RHO2: f64 = f64::from_bits(0x4086_2e42_e709_a95b);

/// Exponent above which the power overflows surely (`RHO3`, `0x1.62e4316ea5df9p+9`).
const RHO3: f64 = f64::from_bits(0x4086_2e43_16ea_5df9);

/// Computes `a * b` as an exact double-double pair (`a_mul()`).
#[inline]
fn a_mul(a: f64, b: f64) -> (f64, f64) {
    let hi = a * b;
    let lo = a.mul_add(b, -hi);
    (hi, lo)
}

/// Computes `(ah + al) * (bh + bl) - al * bl` as a pair (`d_mul()`).
#[inline]
fn d_mul(ah: f64, al: f64, bh: f64, bl: f64) -> (f64, f64) {
    let (hi, lo) = a_mul(ah, bh);
    let t = al.mul_add(bh, lo);
    let lo = ah.mul_add(bl, t);
    (hi, lo)
}

/// Computes `a * (bh + bl)` as a pair (`s_mul()`).
#[inline]
fn s_mul(a: f64, bh: f64, bl: f64) -> (f64, f64) {
    let (hi, lo) = a_mul(a, bh);
    let lo = a.mul_add(bl, lo);
    (hi, lo)
}

/// Computes `a + b` as an exact pair where `|a| >= |b|` (`fast_two_sum()`).
#[inline]
fn fast_two_sum(a: f64, b: f64) -> (f64, f64) {
    let hi = a + b;
    let e = hi - a;
    (hi, b - e)
}

/// Computes `a + (bh + bl)` as a pair where `|a| >= |bh|` (`fast_sum()`).
#[inline]
fn fast_sum(a: f64, bh: f64, bl: f64) -> (f64, f64) {
    let (hi, lo) = fast_two_sum(a, bh);
    (hi, lo + bl)
}

/// Approximates `log(1 + z) - z` as a pair (`p_1()`).
#[inline]
fn p1(z: f64) -> (f64, f64) {
    let (wh, wl) = a_mul(z, z);
    let t = P_1[5].mul_add(z, P_1[4]);
    let mut u = P_1[3].mul_add(z, P_1[2]);
    let mut v = P_1[1].mul_add(z, P_1[0]);

    u = t.mul_add(wh, u);
    v = u.mul_add(wh, v);
    u = v * wh;

    (-0.5 * wh, u.mul_add(z, -0.5 * wl))
}

/// Approximates `exp(z)` as a pair (`q_1()`).
#[inline]
fn q1(z: f64) -> (f64, f64) {
    let mut q = Q_1[4].mul_add(z, Q_1[3]);
    q = q.mul_add(z, Q_1[2]);
    let h0 = q.mul_add(z, Q_1[1]);
    let (hi, lo) = a_mul(z, h0);
    fast_sum(Q_1[0], hi, lo)
}

/// Approximates `log(x)` as a pair `(h, l)` and returns cancellation flag `0`
/// or `1` (`log_1()`).
fn log1(x: f64) -> (f64, f64, usize) {
    let bits = x.to_bits();
    let mut e = (bits >> 52) as i32;
    let mut m = bits & 0x000f_ffff_ffff_ffff;
    let mut t: f64;

    if e != 0 {
        t = f64::from_bits(m | 0x3ff0_0000_0000_0000);
        m += 0x0010_0000_0000_0000;
        e -= 0x3ff;
    } else {
        // `x` is subnormal.
        let k = m.leading_zeros() as i32 - 11;
        e = -0x3fe - k;
        m <<= k as u32;
        t = (m as f64) * pow2_f64(-52);
    }

    // If `m >= sqrt(2) * 2^52`, halve `t` so `1 / sqrt(2) < t < sqrt(2)`.
    let c = u32::from(m >= 0x0016_a09e_667f_3bcd);
    e += c as i32;

    // `i / 2^8 <= t < (i + 1) / 2^8`, `181 <= i <= 362`.
    let i = (m >> (44 + c)) as usize;
    if c != 0 {
        t *= 0.5;
    }

    let r = INVERSE[i - 181];
    let log_inv = LOG_INV[i - 181];

    let z = r.mul_add(t, -1.0);
    let ef = e as f64;
    let th = ef.mul_add(LOG2_H, log_inv[0]);
    let tl = ef.mul_add(LOG2_L, log_inv[1]);

    let (h, l) = fast_sum(th, z, tl);
    let (ph, pl) = p1(z);
    let (mut rh, mut rl) = fast_sum(h, ph, l + pl);

    if e == 0 && rl.abs() > rh.abs() * TWO_M24 {
        (rh, rl) = fast_two_sum(rh, rl);
        return (rh, rl, 1);
    }

    (rh, rl, 0)
}

/// Approximates `s * exp(rh + rl)` as a pair (`exp_1()`).
fn exp1(rh: f64, rl: f64, s: f64) -> (f64, f64) {
    if rh.is_nan() || rh > RHO2 {
        if rh > RHO3 {
            return (f64::MAX * s, f64::MAX * s);
        }
        return (f64::NAN, f64::NAN);
    }

    if rh < RHO1 {
        if rh < RHO0 {
            return (0.0 * s, pow2_f64(-1074) * (0.5 * s));
        }
        return (f64::NAN, f64::NAN);
    }

    let k_f = (rh * INVLOG2).round_ties_even();
    let k = k_f as i32;

    let zh = LOG2H.mul_add(-k_f, rh);
    let zl = LOG2L.mul_add(-k_f, rl);

    let big_m = (k >> 12) + 0x3ff;
    let i2 = ((k >> 6) & 0x3f) as usize;
    let i1 = (k & 0x3f) as usize;
    let t1 = T1[i2];
    let t2 = T2[i1];

    let (eh, el) = d_mul(t2[0], t2[1], t1[0], t1[1]);
    let (qh, ql) = q1(zh + zl);
    let (rh, rl) = d_mul(eh, el, qh, ql);

    let d = f64::from_bits((big_m as u64) << 52) * s;
    (rh * d, rl * d)
}

/// Computes the first phase of `s * x^y`, returning `Some(res)` when the
/// rounding is decided or `None` to defer to the second phase.
pub(super) fn pow_else_none(x: f64, y: f64, s: f64) -> Option<f64> {
    let (mut lh, mut ll, cancel) = log1(x);

    // Avoid spurious underflow/overflow in `y * log(x)`.
    let ey = ((y.to_bits() >> 52) & 0x7ff) as u32;
    if !(0x36..0x7f5).contains(&ey) {
        lh = f64::NAN;
        ll = f64::NAN;
    }

    let (ph, pl) = s_mul(y, lh, ll);
    let (res_h, res_l) = exp1(ph, pl, s);

    let err = ERR[cancel];
    let res_min = res_h + err.mul_add(-res_h, res_l);
    let res_max = res_h + err.mul_add(res_h, res_l);

    if res_min == res_max {
        Some(res_max)
    } else {
        None
    }
}
