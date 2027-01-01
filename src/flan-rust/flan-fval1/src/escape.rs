//! FVAL1 string escaping for single-line and multi-line strings, ported from
//! the JavaScript implementation's `StringEscapes`
//! (`src/flan-js/text-syntax/export/StringEscapes.js`).
//!
//! Matches the manual's rules: `\"` (single-line only), `\\`, `\n`, `\r`,
//! `\t`, and `\e` use their short escapes; runs of other ASCII control
//! characters (`0x00..=0x1f`, `0x7f`) and unpaired surrogates
//! (`0xd800..=0xdfff`) are grouped into a single `\u{...}` escape separated by
//! `, ` (indented) or `,` (compact).

use std::fmt::Write;

use flan_util::FlanString;
use flan_util::flan_string::is_surrogate;

/// Escapes `s` for a single-line FVAL1 string (without surrounding quotes).
pub fn escape_string_content(s: &FlanString, spaced: bool) -> String {
    escape_impl(s, spaced, true)
}

/// Escapes one line of a multi-line FVAL1 string (`"` stays literal).
#[cfg(test)]
pub(crate) fn escape_multiline_line(s: &FlanString, spaced: bool) -> String {
    escape_impl(s, spaced, false)
}

/// Formats `s` as a quoted single-line FVAL1 string literal.
pub fn format_quoted_string(s: &FlanString, spaced: bool) -> String {
    let inner = escape_string_content(s, spaced);
    let mut out = String::with_capacity(inner.len() + 2);
    out.push('"');
    out.push_str(&inner);
    out.push('"');
    out
}

/// Appends one escaped code point to `out`, tracking whether a `\u{...}` run
/// is currently open in `in_u_run`.
pub(crate) fn push_escaped_code_point(
    out: &mut String,
    in_u_run: &mut bool,
    cp: u32,
    spaced: bool,
    escape_quotes: bool,
) {
    if needs_unicode_escape(cp) {
        if *in_u_run {
            out.push_str(if spaced { ", " } else { "," });
        } else {
            out.push_str("\\u{");
            *in_u_run = true;
        }
        let _ = write!(out, "{cp:x}");
        return;
    }

    if *in_u_run {
        out.push('}');
        *in_u_run = false;
    }

    match cp {
        0x22 if escape_quotes => out.push_str("\\\""),
        0x5c => out.push_str("\\\\"),
        0x0a => out.push_str("\\n"),
        0x0d => out.push_str("\\r"),
        0x09 => out.push_str("\\t"),
        0x1b => out.push_str("\\e"),
        _ => {
            let ch = char::from_u32(cp).expect("non-surrogate code point is a char");
            out.push(ch);
        }
    }
}

/// Closes any open `\u{...}` run in `out`.
#[inline]
pub(crate) fn finish_escape_run(out: &mut String, in_u_run: &mut bool) {
    if *in_u_run {
        out.push('}');
        *in_u_run = false;
    }
}

fn escape_impl(s: &FlanString, spaced: bool, escape_quotes: bool) -> String {
    let mut out = String::with_capacity(s.code_point_len());
    let mut in_u_run = false;

    for cp in s.code_points() {
        push_escaped_code_point(&mut out, &mut in_u_run, cp, spaced, escape_quotes);
    }

    finish_escape_run(&mut out, &mut in_u_run);

    out
}

#[inline]
const fn needs_unicode_escape(cp: u32) -> bool {
    if is_surrogate(cp) {
        return true;
    }
    if cp == 0x7f {
        return true;
    }
    cp < 0x20 && !matches!(cp, 0x09 | 0x0a | 0x0d | 0x1b)
}

#[cfg(test)]
mod tests {
    use flan_util::FlanStringAtom;

    use super::{escape_multiline_line, escape_string_content, format_quoted_string};

    #[test]
    fn groups_control_and_surrogate_runs() {
        // Matches `conformance/fval1/types/string/string-round-trips/compact-29.fval`
        // and `indented-29.fval`.
        let s = FlanStringAtom::from_code_points([
            b'a' as u32,
            0x01,
            0x02,
            b'\t' as u32,
            0x7f,
            b'b' as u32,
            0x1f,
            0xd800,
        ])
        .unwrap();
        assert_eq!(
            format_quoted_string(&s, false),
            "\"a\\u{1,2}\\t\\u{7f}b\\u{1f,d800}\""
        );
        assert_eq!(
            format_quoted_string(&s, true),
            "\"a\\u{1, 2}\\t\\u{7f}b\\u{1f, d800}\""
        );
    }

    #[test]
    fn escapes_standard_and_multiline_quotes() {
        let s = FlanStringAtom::from("a\"b\\c\x1b\n\r\t");
        assert_eq!(escape_string_content(&s, false), "a\\\"b\\\\c\\e\\n\\r\\t");
        assert_eq!(escape_multiline_line(&s, false), "a\"b\\\\c\\e\\n\\r\\t");
    }
}
