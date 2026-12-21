//! 256-bit significand floating-point arithmetic (`qint64_t`) for the third
//! phase of CORE-MATH's `cr_pow()`.
//!
//! Ported from CORE-MATH `src/binary64/pow/qint.h` (and `qint_fromd()`,
//! `qint_toi()`, `subnormalize_qint()`, `qint_tod()` of `pow.h`, for
//! round-to-nearest), by Tom Hubrecht and Paul Zimmermann (MIT license; see
//! `flan-util/README.md`).

use core::cmp::Ordering;

use super::pow2_f64;

/// Half a unit in the last place of `1.0`, `2^-53`.
const HALF_ULP: f64 = f64::from_bits(0x3ca0_0000_0000_0000);

/// Quarter of a unit in the last place of `1.0`, `2^-54`.
const QUARTER_ULP: f64 = f64::from_bits(0x3c90_0000_0000_0000);

/// Mask for the low 64 bits of a `u128`.
const M64: u128 = u64::MAX as u128;

/// A number with a 256-bit significand:
/// `(-1)^sgn * (rh * 2^-64 + rl * 2^-192) * 2^(ex - 63)`.
#[derive(Clone, Copy, Debug)]
pub(super) struct Qint {
    pub(super) rh: u128,
    pub(super) rl: u128,
    pub(super) ex: i32,
    pub(super) sgn: u8,
}

impl Qint {
    /// Minus one (`M_ONE_Q`).
    pub(super) const M_ONE: Self = Self::new(1u128 << 127, 0, 0, 1);

    /// 256-bit approximation of `log(2)` (`LOG2_Q`).
    pub(super) const LOG2: Self = Self::new(
        0xb172_17f7_d1cf_79ab_c9e3_b398_03f2_f6af,
        0x40f3_4326_7298_b62d_8a0d_175b_8baa_fa2b,
        -1,
        0,
    );

    /// Approximation of `2^12 / log(2)` (`LOG2_INV_Q`).
    pub(super) const LOG2_INV: Self = Self::new(0xb8aa_3b29_5c17_f0bc_0000_0000_0000_0000, 0, 12, 0);

    /// Zero (`ZERO_Q`).
    pub(super) const ZERO: Self = Self::new(0, 0, 0, 0);

    #[inline]
    pub(super) const fn new(rh: u128, rl: u128, ex: i32, sgn: u8) -> Self {
        Self { rh, rl, ex, sgn }
    }

    #[inline]
    pub(super) const fn hh(self) -> u64 {
        (self.rh >> 64) as u64
    }

    #[inline]
    pub(super) const fn hl(self) -> u64 {
        self.rh as u64
    }

    #[inline]
    pub(super) const fn lh(self) -> u64 {
        (self.rl >> 64) as u64
    }

    #[inline]
    pub(super) const fn ll(self) -> u64 {
        self.rl as u64
    }

    #[inline]
    const fn limbs_u128(self) -> [u128; 4] {
        [
            self.rh >> 64,
            self.rh & M64,
            self.rl >> 64,
            self.rl & M64,
        ]
    }

    /// Converts a finite nonzero `f64` exactly (`qint_fromd()`).
    pub(super) fn from_f64(x: f64) -> Self {
        let bits = x.to_bits();
        let e = ((bits >> 52) & 0x7ff) as i32;
        let m = (bits & 0x000f_ffff_ffff_ffff) + if e != 0 { 0x0010_0000_0000_0000 } else { 0 };
        let t = m.leading_zeros();
        let adj = if t > 11 { (t - 12) as i32 } else { 0 };
        Self::new(((m << t) as u128) << 64, 0, e - 0x3ff - adj, u8::from(x < 0.0))
    }

    fn compare_abs(self, other: Self) -> Ordering {
        self.ex
            .cmp(&other.ex)
            .then_with(|| self.rh.cmp(&other.rh))
            .then_with(|| self.rl.cmp(&other.rl))
    }

    fn compare_abs_22(self, other: Self) -> Ordering {
        self.ex
            .cmp(&other.ex)
            .then_with(|| self.rh.cmp(&other.rh))
    }

    #[inline]
    fn leading_zeros_256(high: u128, low: u128) -> u32 {
        if high != 0 {
            high.leading_zeros()
        } else {
            128 + low.leading_zeros()
        }
    }

    #[inline]
    fn subtract_256(ah: u128, al: u128, bh: u128, bl: u128) -> (u128, u128) {
        let (cl, borrow) = al.overflowing_sub(bl);
        let ch = ah.wrapping_sub(bh).wrapping_sub(u128::from(borrow));
        (ch, cl)
    }

    /// 256-bit sum (`add_qint()`).
    pub(super) fn add(self, other: Self) -> Self {
        if self.rh == 0 && self.rl == 0 {
            return other;
        }
        if other.rh == 0 && other.rl == 0 {
            return self;
        }

        let (a, b) = match self.compare_abs(other) {
            Ordering::Equal => {
                if self.sgn != other.sgn {
                    return Self::ZERO;
                }
                return Self::new(self.rh, self.rl, self.ex + 1, self.sgn);
            }
            Ordering::Less => (other, self),
            Ordering::Greater => (self, other),
        };

        // `|a| > |b|`.
        let k = a.ex - b.ex;
        let mut ah = a.rh;
        let mut al = a.rl;
        let mut bh = b.rh;
        let mut bl = b.rl;

        if k > 0 {
            if k >= 128 {
                bl = if k < 256 { bh >> (k - 128) as u32 } else { 0 };
                bh = 0;
            } else {
                let ku = k as u32;
                bl = (bl >> ku) | (bh << (128 - ku));
                bh >>= ku;
            }
        }

        let mut ex = a.ex;
        let (mut ch, mut cl);

        if a.sgn != b.sgn {
            (ch, cl) = Self::subtract_256(ah, al, bh, bl);
            let mut shift = Self::leading_zeros_256(ch, cl);

            if shift > 0 {
                if shift >= 128 {
                    ah = al.wrapping_shl(shift - 128);
                    al = 0;
                } else {
                    ah = (ah << shift) | (al >> (128 - shift));
                    al <<= shift;
                }

                let sh = shift as i32 - k;
                bh = b.rh;
                bl = b.rl;

                if sh >= 0 {
                    let shu = sh as u32;
                    if shu >= 128 {
                        bh = bl.wrapping_shl(shu - 128);
                        bl = 0;
                    } else if shu > 0 {
                        bh = (bh << shu) | (bl >> (128 - shu));
                        bl <<= shu;
                    }
                } else {
                    let j = (-sh) as u32;
                    if j >= 256 {
                        bl = 0;
                        bh = 0;
                    } else if j >= 128 {
                        bl = bh >> (j - 128);
                        bh = 0;
                    } else {
                        bl = (bh << (128 - j)) | (bl >> j);
                        bh >>= j;
                    }
                }

                ex -= shift as i32;
                (ch, cl) = Self::subtract_256(ah, al, bh, bl);
                shift = Self::leading_zeros_256(ch, cl);
            }

            if shift != 0 {
                ch = (ch << shift) | (cl >> (128 - shift));
                cl <<= shift;
            }
            ex -= shift as i32;
        } else {
            let (sum_h, c_h) = ah.overflowing_add(bh);
            let (sum_l, c_l) = al.overflowing_add(bl);
            ch = sum_h;
            cl = sum_l;

            let mut carry = u8::from(c_h);
            if c_l {
                let (next_h, c2) = ch.overflowing_add(1);
                ch = next_h;
                if c2 {
                    carry += 1;
                }
            }

            if carry != 0 {
                cl = (ch << 127) | (cl >> 1);
                ch = (1u128 << 127) | (ch >> 1);
                ex += 1;
            }
        }

        Self::new(ch, cl, ex, a.sgn)
    }

    /// 128-bit high-half sum (`add_qint_22()`).
    pub(super) fn add22(self, other: Self) -> Self {
        if self.rh == 0 {
            return other;
        }
        if other.rh == 0 {
            return self;
        }

        let (a, b) = match self.compare_abs_22(other) {
            Ordering::Equal => {
                if self.sgn != other.sgn {
                    return Self::ZERO;
                }
                return Self::new(self.rh, self.rl, self.ex + 1, self.sgn);
            }
            Ordering::Less => (other, self),
            Ordering::Greater => (self, other),
        };

        let k = a.ex - b.ex;
        let mut ah = a.rh;
        let mut bh = b.rh;

        if k > 0 {
            bh = if k >= 128 { 0 } else { bh >> (k as u32) };
        }

        let mut ex = a.ex;
        let mut ch: u128;

        if a.sgn != b.sgn {
            ch = ah.wrapping_sub(bh);
            let mut shift = ch.leading_zeros();

            if shift > 0 {
                ah <<= shift;
                bh = if shift as i32 >= k {
                    b.rh.wrapping_shl((shift as i32 - k) as u32)
                } else {
                    b.rh >> ((k - shift as i32) as u32)
                };
                ex -= shift as i32;
                ch = ah.wrapping_sub(bh);
                shift = ch.leading_zeros();
            }

            ch = ch.wrapping_shl(shift);
            ex -= shift as i32;
        } else {
            let (sum, carry) = ah.overflowing_add(bh);
            ch = sum;
            if carry {
                ch = (1u128 << 127) | (ch >> 1);
                ex += 1;
            }
        }

        Self::new(ch, 0, ex, a.sgn)
    }

    #[inline]
    fn normalized_product(t6: u128, t5: u128, a: Self, b: Self) -> Self {
        let sgn = a.sgn ^ b.sgn;
        if (t6 >> 127) == 0 {
            Self::new((t6 << 1) | (t5 >> 127), t5 << 1, a.ex + b.ex, sgn)
        } else {
            Self::new(t6, t5, a.ex + b.ex + 1, sgn)
        }
    }

    #[inline]
    fn product_of(r33: u128, t5: u128, t4: u128, c5: u128, c4: u128, a: Self, b: Self) -> Self {
        let t6 = r33
            .wrapping_add((c5 << 64) | (t5 >> 64))
            .wrapping_add(c4);
        Self::normalized_product(t6, (t5 << 64) | (t4 & M64), a, b)
    }

    /// Full 256-bit product (`mul_qint()`).
    pub(super) fn mul(self, other: Self) -> Self {
        let [ahh, ahl, alh, all] = self.limbs_u128();
        let [bhh, bhl, blh, bll] = other.limbs_u128();

        let r33 = ahh * bhh;
        let r32 = ahh * bhl;
        let r23 = ahl * bhh;
        let r31 = ahh * blh;
        let r13 = alh * bhh;
        let r22 = ahl * bhl;
        let r30 = ahh * bll;
        let r03 = all * bhh;
        let r21 = ahl * blh;
        let r12 = alh * bhl;

        let t3 = (r12 >> 64) + (r21 >> 64) + (r03 >> 64) + (r30 >> 64);

        let (t4, c4_1) = r22.overflowing_add(t3);
        let (t4, c4_2) = t4.overflowing_add(r13);
        let (t4, c4_3) = t4.overflowing_add(r31);
        let c4 = u128::from(c4_1) + u128::from(c4_2) + u128::from(c4_3);

        let (t5, c5_1) = r23.overflowing_add(t4 >> 64);
        let (t5, c5_2) = t5.overflowing_add(r32);
        let c5 = u128::from(c5_1) + u128::from(c5_2);

        Self::product_of(r33, t5, t4, c5, c4, self, other)
    }

    /// 256-bit by 64-bit product (`mul_qint_41()`).
    pub(super) fn mul41(self, other: Self) -> Self {
        let [ahh, ahl, alh, all] = self.limbs_u128();
        let bhh = other.hh() as u128;

        let r33 = ahh * bhh;
        let r23 = ahl * bhh;
        let r13 = alh * bhh;
        let r03 = all * bhh;

        let (t4, c4) = r13.overflowing_add(r03 >> 64);
        let (t5, c5) = r23.overflowing_add(t4 >> 64);

        Self::product_of(r33, t5, t4, u128::from(c5), u128::from(c4), self, other)
    }

    /// 192-bit by 192-bit product (`mul_qint_33()`).
    pub(super) fn mul33(self, other: Self) -> Self {
        let [ahh, ahl, alh, _] = self.limbs_u128();
        let [bhh, bhl, blh, _] = other.limbs_u128();

        let r33 = ahh * bhh;
        let r32 = ahh * bhl;
        let r23 = ahl * bhh;
        let r31 = ahh * blh;
        let r13 = alh * bhh;
        let r22 = ahl * bhl;
        let r21 = ahl * blh;
        let r12 = alh * bhl;

        let t3 = (r12 >> 64) + (r21 >> 64);

        let (t4, c4_1) = r22.overflowing_add(t3);
        let (t4, c4_2) = t4.overflowing_add(r13);
        let (t4, c4_3) = t4.overflowing_add(r31);
        let c4 = u128::from(c4_1) + u128::from(c4_2) + u128::from(c4_3);

        let (t5, c5_1) = r23.overflowing_add(t4 >> 64);
        let (t5, c5_2) = t5.overflowing_add(r32);
        let c5 = u128::from(c5_1) + u128::from(c5_2);

        Self::product_of(r33, t5, t4, c5, c4, self, other)
    }

    /// 192-bit by 64-bit exact product (`mul_qint_31()`).
    pub(super) fn mul31(self, other: Self) -> Self {
        let [ahh, ahl, alh, _] = self.limbs_u128();
        let bhh = other.hh() as u128;

        let r33 = ahh * bhh;
        let r23 = ahl * bhh;
        let r13 = alh * bhh;

        let t4 = r13;
        let (t5, c5) = r23.overflowing_add(t4 >> 64);

        Self::product_of(r33, t5, t4, u128::from(c5), 0, self, other)
    }

    /// 128-bit by 128-bit exact product (`mul_qint_22()`).
    pub(super) fn mul22(self, other: Self) -> Self {
        let [ahh, ahl, _, _] = self.limbs_u128();
        let [bhh, bhl, _, _] = other.limbs_u128();

        let r33 = ahh * bhh;
        let r32 = ahh * bhl;
        let r23 = ahl * bhh;
        let r22 = ahl * bhl;

        let t4 = r22;
        let (t5, c5_1) = r23.overflowing_add(t4 >> 64);
        let (t5, c5_2) = t5.overflowing_add(r32);
        let c5 = u128::from(c5_1) + u128::from(c5_2);

        Self::product_of(r33, t5, t4, c5, 0, self, other)
    }

    /// 128-bit by 64-bit exact product (`mul_qint_21()`).
    pub(super) fn mul21(self, other: Self) -> Self {
        let [ahh, ahl, _, _] = self.limbs_u128();
        let bhh = other.hh() as u128;

        let r33 = ahh * bhh;
        let r23 = ahl * bhh;

        let t6 = r33 + (r23 >> 64);
        let t5 = r23 << 64;

        Self::normalized_product(t6, t5, self, other)
    }

    /// 64-bit by 64-bit exact product (`mul_qint_11()`).
    pub(super) fn mul11(self, other: Self) -> Self {
        let t6 = (self.hh() as u128) * (other.hh() as u128);
        let ex = u32::from((t6 >> 127) == 0);

        Self::new(
            t6 << ex,
            0,
            self.ex + other.ex + 1 - ex as i32,
            self.sgn ^ other.sgn,
        )
    }

    /// Product by an integer (`mul_qint_2()`).
    pub(super) fn mul_int(self, b: i64) -> Self {
        if b == 0 {
            return Self::ZERO;
        }

        let sgn = u8::from(b < 0) ^ self.sgn;
        let mut c = b.unsigned_abs();
        if c == 1 {
            return Self::new(self.rh, self.rl, self.ex, sgn);
        }

        let mut ex = self.ex + 64;
        let k = c.leading_zeros();
        c <<= k;
        ex -= k as i32;

        let cu = c as u128;
        let [hh, hl, lh, ll] = self.limbs_u128();

        let t3 = hh * cu;
        let t2 = hl * cu;
        let t1 = lh * cu;
        let t0 = ll * cu;

        let (t1, c1) = t1.overflowing_add(t0 >> 64);
        let (t2, c2) = t2.overflowing_add((u128::from(c1) << 64) | (t1 >> 64));
        let t3 = t3.wrapping_add((u128::from(c2) << 64) | (t2 >> 64));

        let shift = ((t3 >> 64) as u64).leading_zeros();
        let t2 = (t2 << 64) | (t1 & M64);

        if shift != 0 {
            Self::new((t3 << 1) | (t2 >> 127), t2 << 1, ex - 1, sgn)
        } else {
            Self::new(t3, t2, ex, sgn)
        }
    }

    /// Truncates toward zero to an integer (`qint_toi()`).
    pub(super) fn to_integer(self) -> i64 {
        if self.ex < 0 {
            return 0;
        }
        let r = (self.hh() >> (63 - self.ex) as u32) as i64;
        if self.sgn != 0 { -r } else { r }
    }

    /// Rounds a subnormal `Qint` to its binary64 subnormal precision
    /// (`subnormalize_qint()`).
    fn subnormalized(self) -> Self {
        if self.ex > -1023 {
            return self;
        }

        let ex = -(1011 + self.ex) as u32;
        let hh = self.hh();
        let md = (hh >> (ex - 1)) & 1;

        let lo = (hh & (u64::MAX >> ex)) != 0 || self.hl() != 0 || self.rl != 0;
        let mut hi = hh >> ex;
        hi += if lo { md } else { hi & md };

        let rounded = hi.wrapping_shl(ex);
        if rounded == 0 {
            Self::new(1u128 << 127, 0, self.ex + 1, self.sgn)
        } else {
            Self::new((rounded as u128) << 64, 0, self.ex, self.sgn)
        }
    }

    /// Rounds to nearest `f64`, ties to even (`qint_tod()`).
    pub(super) fn to_f64(self) -> f64 {
        if self.ex == -1075 {
            let hh = self.hh();
            let rb = hh >> 63;
            let sb = (hh << 1) != 0 || self.hl() != 0 || self.rl != 0;
            let result = if rb == 0 || !sb {
                0.0
            } else {
                pow2_f64(-1074)
            };
            return if self.sgn != 0 { -result } else { result };
        }

        let a = self.subnormalized();
        let hh = a.hh();

        let mut r = f64::from_bits((hh >> 11) | (0x3ffu64 << 52));
        let mut rd = 0.0f64;

        if (hh & 0x400) != 0 {
            rd += HALF_ULP;
        }
        if (hh & 0x3ff) != 0 || a.hl() != 0 || a.rl != 0 {
            rd += QUARTER_ULP;
        }

        if a.sgn != 0 {
            r = -r;
            rd = -rd;
        }

        r += rd;

        let e = if a.ex > -1023 {
            if a.ex > 1023 {
                if a.ex == 1024 {
                    r *= 2.0;
                    pow2_f64(1023)
                } else {
                    r = f64::MAX;
                    f64::MAX
                }
            } else {
                pow2_f64(a.ex)
            }
        } else if a.ex < -1074 {
            if a.ex == -1075 {
                r *= 0.5;
                pow2_f64(-1074)
            } else {
                r = pow2_f64(-1074);
                pow2_f64(-1074)
            }
        } else {
            pow2_f64(a.ex)
        };

        r * e
    }
}
