//! Canonical formatting of Flan `float` values.
//!
//! Follows ECMA-262 `Number::toString(x, 10)` via `ryu-js` for finite values,
//! appending `.0` whenever the decimal string would otherwise contain neither
//! a dot nor an exponent (so every `float` is syntactically distinct from an
//! `int`). Non-finite values format as `infinity`, `-infinity`, and `nan`;
//! negative zero formats as `-0.0`.

/// Formats an IEEE 754 `f64` in Flan's canonical output form.
pub fn format_float(x: f64) -> String {
    if x.is_nan() {
        return "nan".to_string();
    }
    if x.is_infinite() {
        return if x.is_sign_negative() {
            "-infinity".to_string()
        } else {
            "infinity".to_string()
        };
    }
    if x == 0.0 {
        return if x.is_sign_negative() {
            "-0.0".to_string()
        } else {
            "0.0".to_string()
        };
    }

    let mut buf = ryu_js::Buffer::new();
    let s = buf.format_finite(x);
    if s.contains('.') || s.contains('e') {
        s.to_string()
    } else {
        let mut out = String::with_capacity(s.len() + 2);
        out.push_str(s);
        out.push_str(".0");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::format_float;

    #[test]
    fn formats_special_and_zero_values() {
        assert_eq!(format_float(0.0), "0.0");
        assert_eq!(format_float(-0.0), "-0.0");
        assert_eq!(format_float(f64::INFINITY), "infinity");
        assert_eq!(format_float(f64::NEG_INFINITY), "-infinity");
        assert_eq!(format_float(f64::NAN), "nan");
        assert_eq!(format_float(-f64::NAN), "nan");
    }

    #[test]
    fn matches_ecma262_thresholds_ties_and_dot_zero() {
        // Cases from `src/flan-system/skeletons/core/base/Float.flan` and
        // `conformance/fval1/types/float/`.
        assert_eq!(format_float(1.0), "1.0");
        assert_eq!(format_float(-1.0), "-1.0");
        assert_eq!(format_float(100.0), "100.0");
        assert_eq!(format_float(1000.0), "1000.0");
        assert_eq!(format_float(0.5), "0.5");
        assert_eq!(format_float(-0.5), "-0.5");
        assert_eq!(format_float(12.345), "12.345");
        assert_eq!(format_float(1e-6), "0.000001");
        assert_eq!(format_float(1e-7), "1e-7");
        assert_eq!(format_float(1.5e-7), "1.5e-7");
        assert_eq!(format_float(1e20), "100000000000000000000.0");
        assert_eq!(format_float(1e21), "1e+21");
        assert_eq!(format_float(1.23e21), "1.23e+21");
        assert_eq!(format_float(5e-324), "5e-324");
        assert_eq!(format_float(f64::MAX), "1.7976931348623157e+308");
        assert_eq!(format_float(1e15), "1000000000000000.0");

        // Exact ties must round to even final digit (ECMA-262 / `Number::toString`):
        // 2^50 + 0.25 == 1125899906842624.25.
        let tie = ((1u64 << 50) as f64) + 0.25;
        assert_eq!(format_float(tie), "1125899906842624.2");
        assert_eq!(format_float(-tie), "-1125899906842624.2");
    }
}
