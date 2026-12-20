//! Canonical formatting of Flan `float` values.
//!
//! Follows ECMA-262 `Number::toString(x, 10)` for finite values, appending `.0`
//! whenever the decimal string would otherwise contain neither a dot nor an
//! exponent (so every `float` is syntactically distinct from an `int`).
//! Non-finite values format as `infinity`, `-infinity`, and `nan`; negative
//! zero formats as `-0.0`.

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

    let neg = x.is_sign_negative();
    let abs = x.abs();

    // Rust's `{:e}` emits shortest round-trip digits (ties-to-even) in the
    // form `<d>[.<rest>]e<exp>`, matching ECMA-262's digit selection.
    let sci = format!("{abs:e}");
    let (mantissa, exp_str) = sci
        .split_once('e')
        .expect("scientific float formatting always contains 'e'");
    let exp: i32 = exp_str
        .parse()
        .expect("scientific float formatting exponent is a valid i32");

    let mut digits = String::with_capacity(mantissa.len());
    for b in mantissa.bytes() {
        if b != b'.' {
            digits.push(b as char);
        }
    }

    let k = digits.len() as i32;
    let n = exp + 1;

    let mut out = String::with_capacity(digits.len() + 12);
    if neg {
        out.push('-');
    }

    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
        out.push_str(".0");
    } else if 0 < n && n <= 21 {
        let split = n as usize;
        out.push_str(&digits[..split]);
        out.push('.');
        out.push_str(&digits[split..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        if k == 1 {
            out.push_str(&digits);
        } else {
            out.push_str(&digits[..1]);
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        if exp >= 0 {
            out.push('+');
        }
        out.push_str(&exp.to_string());
    }

    out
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
    fn matches_ecma262_thresholds_and_dot_zero() {
        // Cases from `docs/manual/data-model/float.md` and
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
    }
}
