//! 128-bit significand floating-point arithmetic (`dint64_t`) for the second
//! phase of CORE-MATH's `cr_pow()`.
//!
//! Ported from CORE-MATH `src/binary64/pow/dint.h` (and `dint_toi()`,
//! `dint_tod()`, `dint_tod_subnormal()` of `pow.h`, for round-to-nearest), by
//! Tom Hubrecht and Paul Zimmermann (MIT license; see `flan-util/README.md`).

use core::cmp::Ordering;

use super::pow2_f64;

/// Half a unit in the last place of `1.0`, `2^-53`.
const HALF_ULP: f64 = f64::from_bits(0x3ca0_0000_0000_0000);

/// Quarter of a unit in the last place of `1.0`, `2^-54`.
const QUARTER_ULP: f64 = f64::from_bits(0x3c90_0000_0000_0000);

/// A number with a 128-bit significand:
/// `(-1)^sgn * (hi + lo / 2^64) * 2^(ex - 63)`.
#[derive(Clone, Copy, Debug)]
pub(super) struct Dint {
    pub(super) hi: u64,
    pub(super) lo: u64,
    pub(super) ex: i32,
    pub(super) sgn: u8,
}

impl Dint {
    /// Minus one (`M_ONE`).
    pub(super) const M_ONE: Self = Self::new(0x8000_0000_0000_0000, 0, 0, 1);

    /// Nearest 128-bit approximation of `log(2)` (`LOG2`).
    pub(super) const LOG2: Self =
        Self::new(0xb172_17f7_d1cf_79ab, 0xc9e3_b398_03f2_f6af, -1, 0);

    /// Approximation of `2^12 / log(2)` (`LOG2_INV`).
    pub(super) const LOG2_INV: Self = Self::new(0xb8aa_3b29_5c17_f0bc, 0, 12, 0);

    /// Zero (`ZERO`).
    pub(super) const ZERO: Self = Self::new(0, 0, -1076, 0);

    #[inline]
    pub(super) const fn new(hi: u64, lo: u64, ex: i32, sgn: u8) -> Self {
        Self { hi, lo, ex, sgn }
    }

    #[inline]
    pub(super) const fn r(self) -> u128 {
        ((self.hi as u128) << 64) | (self.lo as u128)
    }

    #[inline]
    const fn from_r(r: u128, ex: i32, sgn: u8) -> Self {
        Self {
            hi: (r >> 64) as u64,
            lo: r as u64,
            ex,
            sgn,
        }
    }

    /// Converts a finite nonzero `f64` exactly (`dint_fromd()`).
    pub(super) fn from_f64(x: f64) -> Self {
        let bits = x.to_bits();
        let e = ((bits >> 52) & 0x7ff) as i32;
        let m = (bits & 0x000f_ffff_ffff_ffff) + if e != 0 { 0x0010_0000_0000_0000 } else { 0 };
        let t = m.leading_zeros();
        let adj = if t > 11 { (t - 12) as i32 } else { 0 };
        Self::new(m << t, 0, e - 0x3ff - adj, u8::from(x < 0.0))
    }

    /// Compares magnitudes (`cmp_dint_abs()`).
    pub(super) fn compare_abs(self, other: Self) -> Ordering {
        if self.hi == 0 {
            return if other.hi == 0 {
                Ordering::Equal
            } else {
                Ordering::Less
            };
        }
        if other.hi == 0 {
            return Ordering::Greater;
        }
        self.ex
            .cmp(&other.ex)
            .then_with(|| self.r().cmp(&other.r()))
    }

    /// Compares magnitudes by exponent and high 64 bits (`cmp_dint_11()`).
    fn compare_abs_11(self, other: Self) -> Ordering {
        self.ex
            .cmp(&other.ex)
            .then_with(|| self.hi.cmp(&other.hi))
    }

    /// 128-bit sum (`add_dint()`).
    pub(super) fn add(self, other: Self) -> Self {
        let mut a = self;
        let mut b = other;

        if (a.hi | a.lo) == 0 {
            return b;
        }

        match a.compare_abs(b) {
            Ordering::Equal => {
                if a.sgn != b.sgn {
                    return Self::ZERO;
                }
                return Self::new(a.hi, a.lo, a.ex + 1, a.sgn);
            }
            Ordering::Less => {
                core::mem::swap(&mut a, &mut b);
            }
            Ordering::Greater => {}
        }

        // `|a| > |b|`, so `a.ex >= b.ex`.
        let big_a = a.r();
        let k = a.ex - b.ex;
        let mut big_b = b.r();

        if k != 0 {
            big_b = if k > 0 && k < 128 {
                big_b >> (k as u32)
            } else {
                0
            };
        }

        let mut ex = a.ex;
        let mut c: u128;

        if a.sgn != b.sgn {
            c = big_a.wrapping_sub(big_b);
            let mut shift = c.leading_zeros();

            if shift > 0 {
                c = if k == 1 {
                    big_a
                        .wrapping_shl(shift)
                        .wrapping_sub(b.r().wrapping_shl(shift - 1))
                } else {
                    big_a
                        .wrapping_shl(shift)
                        .wrapping_sub(big_b.wrapping_shl(shift))
                };
                ex -= shift as i32;
                shift = ((c >> 64) as u64).leading_zeros();
            }

            c = c.wrapping_shl(shift);
            ex -= shift as i32;
        } else {
            c = big_a.wrapping_add(big_b);
            if c < big_a {
                c = (1u128 << 127) | (c >> 1);
                ex += 1;
            }
        }

        Self::from_r(c, ex, a.sgn)
    }

    /// 64-bit high-half sum (`add_dint_11()`).
    pub(super) fn add11(self, other: Self) -> Self {
        let mut a = self;
        let mut b = other;

        if a.hi == 0 {
            return b;
        }
        if b.hi == 0 {
            return a;
        }

        match a.compare_abs_11(b) {
            Ordering::Equal => {
                if a.sgn != b.sgn {
                    return Self::ZERO;
                }
                return Self::new(a.hi, a.lo, a.ex + 1, a.sgn);
            }
            Ordering::Less => {
                core::mem::swap(&mut a, &mut b);
            }
            Ordering::Greater => {}
        }

        let big_a = a.hi;
        let mut big_b = b.hi;

        if a.ex > b.ex {
            let k = a.ex - b.ex;
            big_b = if k < 64 { big_b >> (k as u32) } else { 0 };
        }

        let mut ex = a.ex;
        let mut c: u64;

        if a.sgn != b.sgn {
            c = big_a.wrapping_sub(big_b);
            let mut shift = c.leading_zeros();

            if shift > 0 {
                c = big_a
                    .wrapping_shl(shift)
                    .wrapping_sub(big_b.wrapping_shl(shift));
                ex -= shift as i32;
                shift = c.leading_zeros();
            }

            c = c.wrapping_shl(shift);
            ex -= shift as i32;
        } else {
            c = big_a.wrapping_add(big_b);
            if c < big_a {
                c = (1u64 << 63) | (c >> 1);
                ex += 1;
            }
        }

        Self::new(c, other.lo, ex, a.sgn)
    }

    /// 128-bit product (`mul_dint()`).
    pub(super) fn mul(self, other: Self) -> Self {
        let bh = other.hi as u128;
        let bl = other.lo as u128;
        let ah = self.hi as u128;
        let al = self.lo as u128;

        let m1 = ah * bl;
        let m2 = al * bh;
        let mut r = (ah * bh) + (m1 >> 64) + (m2 >> 64);

        let ex = (r >> 127) as u32;
        r <<= 1 - ex;

        Self::from_r(r, self.ex + other.ex + ex as i32, self.sgn ^ other.sgn)
    }

    /// High-64 by high-64 exact product (`mul_dint_11()`).
    pub(super) fn mul11(self, other: Self) -> Self {
        let mut r = (self.hi as u128) * (other.hi as u128);
        let ex = (r >> 127) as u32;
        r <<= 1 - ex;

        Self::from_r(r, self.ex + other.ex + ex as i32, self.sgn ^ other.sgn)
    }

    /// 128-bit by high-64 product (`mul_dint_21()`).
    pub(super) fn mul21(self, other: Self) -> Self {
        let bh = other.hi as u128;
        let mut r = (self.hi as u128 * bh) + ((self.lo as u128 * bh) >> 64);
        let ex = (r >> 127) as u32;
        r <<= 1 - ex;

        Self::from_r(r, self.ex + other.ex + ex as i32, self.sgn ^ other.sgn)
    }

    /// Product by an integer (`mul_dint_int64()`).
    pub(super) fn mul_int(self, b: i64) -> Self {
        if b == 0 {
            return Self::ZERO;
        }

        let c = b.unsigned_abs() as u128;
        let sgn = if b < 0 { 1 - self.sgn } else { self.sgn };
        let mut ex = self.ex + 64;
        let mut r = (self.hi as u128) * c;

        let rh = (r >> 64) as u64;
        let m = if rh != 0 { rh.leading_zeros() } else { 64 };

        r <<= m;
        ex -= m as i32;

        let l = (((self.lo as u128) * c).wrapping_shl(m - 1)) >> 63;
        r = r.wrapping_add(l);

        if r < l {
            r = (1u128 << 127) | (r >> 1);
            ex += 1;
        }

        Self::from_r(r, ex, sgn)
    }

    /// Truncates toward zero to an integer (`dint_toi()`).
    pub(super) fn to_integer(self) -> i64 {
        if self.ex < 0 {
            return 0;
        }
        let r = (self.hi >> (63 - self.ex) as u32) as i64;
        if self.sgn != 0 { -r } else { r }
    }

    /// Rounds to nearest `f64`, ties to even (`dint_tod()`).
    pub(super) fn to_f64(self) -> f64 {
        if self.ex < -1022 {
            return self.to_subnormal();
        }

        let hi = self.hi;
        let mut r = f64::from_bits((hi >> 11) | (0x3ffu64 << 52));
        let mut rd = 0.0f64;

        if ((hi >> 10) & 1) != 0 {
            rd += HALF_ULP;
        }
        if (hi & 0x3ff) != 0 || self.lo != 0 {
            rd += QUARTER_ULP;
        }

        if self.sgn != 0 {
            r = -r;
            rd = -rd;
        }

        r += rd;

        let e = if self.ex > 1023 {
            if self.ex == 1024 {
                r *= 2.0;
                pow2_f64(1023)
            } else {
                r = f64::MAX;
                f64::MAX
            }
        } else {
            pow2_f64(self.ex)
        };

        r * e
    }

    /// Rounds a subnormal `Dint` to nearest `f64`, ties to even
    /// (`dint_tod_subnormal()`).
    fn to_subnormal(self) -> f64 {
        let ex = -(1011 + self.ex);
        let hi = self.hi;

        if ex >= 64 {
            let rb = hi >> 63;
            let sb = (hi << 1) | self.lo;
            let result = if ex > 64 || rb == 0 || sb == 0 {
                0.0
            } else {
                pow2_f64(-1074)
            };
            return if self.sgn != 0 { -result } else { result };
        }

        let ex_u = ex as u32;
        let rb = (hi >> (ex_u - 1)) & 1;
        let sb = (hi << (65 - ex_u)) != 0 || self.lo != 0;
        let mut m = hi >> ex_u;
        m += if sb { rb } else { m & rb };

        f64::from_bits(m | ((self.sgn as u64) << 63))
    }
}
