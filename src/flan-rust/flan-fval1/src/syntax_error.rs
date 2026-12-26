//! Syntax error and location types for FVAL1 parsing.

use std::fmt;

use flan_data_model::{Problem, ProblemError, RuntimeError};
use flan_util::{
    FlanStringAtom, LineTally, content_of_string, decode_wtf8_next, is_wtf8_boundary, visible_of,
    visible_of_wtf8_bytes,
};
use num_bigint::BigInt;

/// Maximum nesting depth accepted by the FVAL1 reader and writer.
pub const MAX_DEPTH: usize = 512;

/// Source location attached to a [`SyntaxError`].
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SyntaxLocation {
    /// Optional source path (e.g., `"(stdin)"`, `"(program)"`, or a file path).
    pub path: Option<String>,
    /// Optional 1-based line number.
    pub line: Option<usize>,
    /// Optional 1-based column number (in Unicode code points).
    pub column: Option<usize>,
}

impl SyntaxLocation {
    /// Computes the 1-based line and column of `byte_offset` in `src`.
    /// Clamps out-of-bounds offsets to `src.len()` and aligns mid-character
    /// offsets down to the containing UTF-8 character boundary.
    pub fn from_offset(src: &str, path: Option<&str>, byte_offset: usize) -> Self {
        Self::from_offset_with_origin(src, path, byte_offset, crate::StreamOrigin::default())
    }

    /// Computes the 1-based line and column of `byte_offset` in `src`, starting
    /// from `origin` (for text read from a stream after earlier reads).
    pub fn from_offset_with_origin(
        src: &str,
        path: Option<&str>,
        byte_offset: usize,
        origin: crate::StreamOrigin,
    ) -> Self {
        let mut end = byte_offset.min(src.len());
        while end > 0 && !src.is_char_boundary(end) {
            end -= 1;
        }
        let mut tally = LineTally::starting_at(origin.line, origin.column, origin.after_cr);
        tally.add_str(&src[..end]);
        let pos = tally.position();
        Self {
            path: path.map(str::to_string),
            line: Some(pos.line),
            column: Some(pos.column),
        }
    }

    /// Computes the 1-based line and column of `byte_offset` in a well-formed
    /// WTF-8 byte slice `bytes` (which may contain unpaired surrogates).
    /// Clamps out-of-bounds offsets to `bytes.len()` and aligns mid-code-point
    /// offsets down to the containing WTF-8 boundary.
    pub fn from_wtf8_offset(bytes: &[u8], path: Option<&str>, byte_offset: usize) -> Self {
        let mut end = byte_offset.min(bytes.len());
        while end > 0 && !is_wtf8_boundary(bytes, end) {
            end -= 1;
        }
        if let Ok(utf8) = std::str::from_utf8(&bytes[..end]) {
            let mut tally = LineTally::new();
            tally.add_str(utf8);
            let pos = tally.position();
            return Self {
                path: path.map(str::to_string),
                line: Some(pos.line),
                column: Some(pos.column),
            };
        }
        let mut tally = LineTally::new();
        let mut pos = 0usize;
        while pos < end {
            let Some((cp, next)) = decode_wtf8_next(bytes, pos) else {
                break;
            };
            pos = next;
            if let Some(ch) = char::from_u32(cp) {
                tally.add_char(ch);
            } else {
                // Lone surrogate is one non-line-break code point.
                tally.add_char('\u{FFFD}');
            }
        }
        let lc = tally.position();
        Self {
            path: path.map(str::to_string),
            line: Some(lc.line),
            column: Some(lc.column),
        }
    }
}

impl fmt::Display for SyntaxLocation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (&self.path, self.line, self.column) {
            (Some(p), Some(l), Some(c)) => write!(f, "{}:{l}:{c}", visible_of(p)),
            (None, Some(l), Some(c)) => write!(f, "{l}:{c}"),
            (Some(p), _, _) => f.write_str(&visible_of(p)),
            (None, _, _) => Ok(()),
        }
    }
}

/// Error reported when input text is not well-formed.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SyntaxError {
    /// Error message without any location prefix.
    pub message: String,
    /// Where the syntax error occurred.
    pub location: SyntaxLocation,
    /// Whether this error exceeds an implementation limit and ends the run.
    pub ends_run: bool,
}

impl SyntaxError {
    /// Creates a syntax error at `location`.
    pub fn new(message: impl Into<String>, location: SyntaxLocation) -> Self {
        Self {
            message: message.into(),
            location,
            ends_run: false,
        }
    }

    /// Creates a syntax error past an implementation limit (which ends the
    /// run).
    pub fn past_limit(message: impl Into<String>, location: SyntaxLocation) -> Self {
        Self {
            message: message.into(),
            location,
            ends_run: true,
        }
    }

    /// Converts this syntax error into a [`RuntimeError`] carrying
    /// `core.problem.NotWellFormed@1`, preserving `ends_run` for errors past
    /// implementation limits.
    ///
    /// Returns [`ProblemError::SymbolTooLong`] if `format_name` exceeds
    /// [`MAX_SYMBOL_LENGTH`](flan_data_model::MAX_SYMBOL_LENGTH) code points.
    pub fn into_runtime_error(
        &self,
        format_name: Option<&str>,
    ) -> Result<RuntimeError, ProblemError> {
        self.into_runtime_error_with_path(format_name, None)
    }

    /// Converts this syntax error into a [`RuntimeError`] carrying
    /// `core.problem.NotWellFormed@1`, overriding `path` with a raw
    /// [`FlanStringAtom`] when supplied so unpaired surrogates in the path are
    /// preserved in the problem's payload and only escaped for display.
    ///
    /// Returns [`ProblemError::SymbolTooLong`] if `format_name` exceeds
    /// [`MAX_SYMBOL_LENGTH`](flan_data_model::MAX_SYMBOL_LENGTH) code points.
    pub fn into_runtime_error_with_path(
        &self,
        format_name: Option<&str>,
        raw_path: Option<&FlanStringAtom>,
    ) -> Result<RuntimeError, ProblemError> {
        let path = raw_path
            .cloned()
            .or_else(|| self.location.path.as_deref().map(FlanStringAtom::from));
        let err = RuntimeError::try_new(Problem::NotWellFormed {
            format_name: format_name.map(FlanStringAtom::from),
            message: FlanStringAtom::from(self.message.as_str()),
            path,
            line: self.location.line.map(BigInt::from),
            column: self.location.column.map(BigInt::from),
        })?;
        Ok(if self.ends_run { err.ending_run() } else { err })
    }

    // -----------------------------------------------------------------------
    // Catalog error factories (mirroring `FlanSyntaxError.js`)
    // -----------------------------------------------------------------------

    pub(crate) fn invalid_utf8(byte_offset: usize, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Invalid UTF-8 byte sequence at byte {byte_offset}."),
            location,
        )
    }

    /// Expected `what` at `location`.
    #[doc(hidden)]
    pub fn expected(what: &str, location: SyntaxLocation) -> Self {
        Self::new(format!("Expected {what}."), location)
    }

    pub fn no_value(location: SyntaxLocation) -> Self {
        Self::new("Expected a value; found none.", location)
    }

    /// Unexpected token where `what` was expected.
    #[doc(hidden)]
    pub fn unexpected_token(token_text: &str, what: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Unexpected token `{}`; expected {what}.",
                visible_of(token_text)
            ),
            location,
        )
    }

    /// Unexpected token (possibly containing unpaired surrogates in WTF-8)
    /// where `what` was expected.
    pub(crate) fn unexpected_token_bytes(
        token_bytes: &[u8],
        what: &str,
        location: SyntaxLocation,
    ) -> Self {
        Self::new(
            format!(
                "Unexpected token `{}`; expected {what}.",
                visible_of_wtf8_bytes(token_bytes)
            ),
            location,
        )
    }

    /// Unexpected token after `what`.
    #[doc(hidden)]
    pub fn unexpected_token_after(token_text: &str, what: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Unexpected token `{}` after {what}.",
                visible_of(token_text)
            ),
            location,
        )
    }

    /// Unexpected token (possibly containing unpaired surrogates in WTF-8)
    /// after `what`.
    pub(crate) fn unexpected_token_after_bytes(
        token_bytes: &[u8],
        what: &str,
        location: SyntaxLocation,
    ) -> Self {
        Self::new(
            format!(
                "Unexpected token `{}` after {what}.",
                visible_of_wtf8_bytes(token_bytes)
            ),
            location,
        )
    }

    /// Unmatched closing delimiter.
    #[doc(hidden)]
    pub fn unmatched_closer(closer: &str, location: SyntaxLocation) -> Self {
        Self::new(format!("Unmatched `{}`.", visible_of(closer)), location)
    }

    /// Unexpected reserved word.
    #[doc(hidden)]
    pub fn unexpected_word(word: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Unexpected word: `{}`.", visible_of(word)),
            location,
        )
    }

    pub(crate) fn unexpected_code_point(cp: u32, location: SyntaxLocation) -> Self {
        match char::from_u32(cp) {
            Some(ch) => Self::unexpected_character(ch, location),
            None => Self::new(format!("Unexpected character: `\\u{{{cp:x}}}`."), location),
        }
    }

    pub(crate) fn unexpected_character(ch: char, location: SyntaxLocation) -> Self {
        let mut buf = [0u8; 4];
        let shown = visible_of(ch.encode_utf8(&mut buf));
        Self::new(format!("Unexpected character: `{shown}`."), location)
    }

    /// Trailing comma not allowed.
    #[doc(hidden)]
    pub fn trailing_comma(location: SyntaxLocation) -> Self {
        Self::new("Trailing comma not allowed.", location)
    }

    pub(crate) fn unterminated_block_comment(location: SyntaxLocation) -> Self {
        Self::new("Unterminated block comment.", location)
    }

    pub(crate) fn unterminated_string(location: SyntaxLocation) -> Self {
        Self::new("Unterminated string.", location)
    }

    pub(crate) fn string_control_character(cp: u32, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Control character `\\u{{{cp:x}}}` in a string must be escaped."),
            location,
        )
    }

    pub(crate) fn invalid_escape_code_point(cp: u32, location: SyntaxLocation) -> Self {
        match char::from_u32(cp) {
            Some(ch) => Self::invalid_escape(ch, location),
            None => Self::new(format!("Invalid escape: `\\\\u{{{cp:x}}}`."), location),
        }
    }

    pub(crate) fn invalid_escape(ch: char, location: SyntaxLocation) -> Self {
        let mut buf = [0u8; 4];
        let shown = visible_of(ch.encode_utf8(&mut buf));
        Self::new(format!("Invalid escape: `\\{shown}`."), location)
    }

    pub(crate) fn invalid_unicode_escape(location: SyntaxLocation) -> Self {
        Self::new("Invalid `\\u{...}` escape.", location)
    }

    pub(crate) fn code_point_out_of_range(hex: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Code point out of range: `\\u{{{}}}`.", visible_of(hex)),
            location,
        )
    }

    pub(crate) fn multi_line_string_dash_no_lines(location: SyntaxLocation) -> Self {
        Self::new(
            "Cannot use `-` to end a multi-line string with no lines.",
            location,
        )
    }

    pub(crate) fn multi_line_string_dash_no_newline(location: SyntaxLocation) -> Self {
        Self::new(
            "Cannot use `-` to end a multi-line string whose last line ends with `\\`.",
            location,
        )
    }

    pub(crate) fn multi_line_string_indentation(location: SyntaxLocation) -> Self {
        Self::new(
            "A line of a multi-line string must match the indentation of its closing quotes.",
            location,
        )
    }

    pub(crate) fn multi_line_string_quotes(
        count: usize,
        opening: usize,
        has_dash: bool,
        location: SyntaxLocation,
    ) -> Self {
        let begins = if has_dash {
            format!("`-` and {count} quotes")
        } else {
            format!("{count} quotes")
        };
        Self::new(
            format!(
                "Cannot begin a line of a multi-line string with {begins}; the string opens with {opening}."
            ),
            location,
        )
    }

    pub(crate) fn invalid_number(text: &str, location: SyntaxLocation) -> Self {
        Self::new(format!("Invalid number: `{}`.", visible_of(text)), location)
    }

    pub(crate) fn number_out_of_range(text: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Number out of range: `{}`.", visible_of(text)),
            location,
        )
    }

    pub(crate) fn invalid_symbol(name: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Invalid symbol: `@{}`.", visible_of(name)),
            location,
        )
    }

    pub(crate) fn invalid_symbol_version(name: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Invalid symbol version: `@{}`.", visible_of(name)),
            location,
        )
    }

    /// Invalid record key.
    #[doc(hidden)]
    pub fn invalid_record_key(word: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Invalid record key: `{}`.", visible_of(word)),
            location,
        )
    }

    /// Duplicate record key.
    #[doc(hidden)]
    pub fn duplicate_key(key: &FlanStringAtom, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Duplicate key: `{}`.", content_of_string(key)),
            location,
        )
    }

    pub(crate) fn invalid_tag(word: &str, location: SyntaxLocation) -> Self {
        Self::new(format!("Invalid tag: `{}`.", visible_of(word)), location)
    }

    pub(crate) fn invalid_tag_version(word: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Invalid tag version: `{}`.", visible_of(word)),
            location,
        )
    }

    pub(crate) fn identifier_pickle_tag(text: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("The pickle tag `{text}` must be quoted: write `#\"{text}\"`."),
            location,
        )
    }

    pub(crate) fn fval1_pickle_tag_outside_syntax(text: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Cannot use the pickle tag `{}` in FVAL1: it is not a valid type tag.",
                visible_of(text)
            ),
            location,
        )
    }

    pub(crate) fn fval1_hash_tag_outside_syntax(text: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Cannot use the hash tag `{}` in FVAL1: it is not a valid tag.",
                visible_of(text)
            ),
            location,
        )
    }

    /// A `char` whose content is in brackets.
    #[doc(hidden)]
    pub fn char_in_brackets(location: SyntaxLocation) -> Self {
        Self::new(
            "Cannot use a `[` after `#char`: write `#char(<value>)`.",
            location,
        )
    }

    /// A literal in a program, of which no value can be made whatever runs. The
    /// error is what making it would be, `problem`, and has its message.
    #[doc(hidden)]
    pub fn impossible_literal(problem: Problem, location: SyntaxLocation) -> Self {
        let err = match RuntimeError::try_new(problem) {
            Ok(err) => err,
            Err(ProblemError::SymbolTooLong) => RuntimeError::symbol_too_long(),
            Err(ProblemError::IntTooLarge) => RuntimeError::int_too_large(),
            Err(ProblemError::EmptyField(field)) => {
                unreachable!("empty problem field `{field}`")
            }
        };
        let message = err.message().expect("a catalogued problem has a message");
        Self::new(message.to_string_lossy(), location)
    }

    /// A `char` whose number isn't a code point.
    #[doc(hidden)]
    pub fn char_out_of_range(text: &str, location: SyntaxLocation) -> Self {
        Self::new(format!("Code point out of range: `{text}`."), location)
    }

    /// A `char` whose string or symbol, as `type_name` says, isn't one code point.
    #[doc(hidden)]
    pub fn char_wrong_length(type_name: &str, length: usize, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "A `char` must be one code point; got a `{type_name}` of {length} code points."
            ),
            location,
        )
    }

    /// A `quant` whose unit and value are in brackets.
    #[doc(hidden)]
    pub fn quant_in_brackets(location: SyntaxLocation) -> Self {
        Self::new(
            "Cannot use a `[` after `#quant`: write `#quant(<unit>: <value>)`.",
            location,
        )
    }

    pub(crate) fn fval1_quant_unit_outside_syntax(text: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Cannot use the quant unit `{}` in FVAL1: it is not a valid tag.",
                visible_of(text)
            ),
            location,
        )
    }

    /// Not an identifier.
    #[doc(hidden)]
    pub fn not_identifier(word: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Not an identifier: `{}`.", visible_of(word)),
            location,
        )
    }

    pub(crate) fn positional_after_keyword(location: SyntaxLocation) -> Self {
        Self::new(
            "Cannot put a positional argument after a keyword argument.",
            location,
        )
    }

    pub(crate) fn keyword_arg_twice(key: &FlanStringAtom, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Cannot give the keyword argument `{}` twice.",
                content_of_string(key)
            ),
            location,
        )
    }

    /// A negative index of an indexed entry in a program's array literal.
    #[doc(hidden)]
    pub fn indexed_entry_negative(index: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("An indexed entry's index must not be negative; got `{index}`."),
            location,
        )
    }

    /// Non-positive hole count.
    #[doc(hidden)]
    pub fn hole_count_not_positive(location: SyntaxLocation) -> Self {
        Self::new("Hole count must be a positive integer.", location)
    }

    pub(crate) fn unknown_format_prefix(prefix: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Unknown format prefix `{}`.", visible_of(prefix)),
            location,
        )
    }

    pub(crate) fn invalid_hex_digits(run: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Invalid hex digits: `{}`.", visible_of(run)),
            location,
        )
    }

    pub(crate) fn odd_hex_digits(digits: &str, location: SyntaxLocation) -> Self {
        Self::new(
            format!("Odd number of hex digits: `{}`.", visible_of(digits)),
            location,
        )
    }

    pub(crate) fn base64_payload_standard_character(ch: char, location: SyntaxLocation) -> Self {
        Self::new(
            format!(
                "Invalid base64 payload: `{ch}` is a standard base64 character; base64url uses `-` and `_`."
            ),
            location,
        )
    }

    pub(crate) fn base64_payload_padded(location: SyntaxLocation) -> Self {
        Self::new("Invalid base64 payload: Padding is not allowed.", location)
    }

    pub(crate) fn base64_payload_bad_length(location: SyntaxLocation) -> Self {
        Self::new(
            "Invalid base64 payload: Invalid base64url length.",
            location,
        )
    }

    pub(crate) fn base64_payload_non_canonical(location: SyntaxLocation) -> Self {
        Self::new(
            "Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.",
            location,
        )
    }

    /// Symbol too long.
    #[doc(hidden)]
    pub fn symbol_too_long(max: usize, location: SyntaxLocation) -> Self {
        Self::new(
            format!("`symbol` too long: more than {max} code points."),
            location,
        )
    }

    /// Array too long (past limit).
    #[doc(hidden)]
    pub fn array_too_long(max: usize, location: SyntaxLocation) -> Self {
        Self::past_limit(
            format!("Array too long: more than {max} elements."),
            location,
        )
    }

    /// Token too long (past string-length limit).
    #[doc(hidden)]
    pub fn token_too_long(max: usize, location: SyntaxLocation) -> Self {
        Self::past_limit(
            format!("Token too long: more than {max} UTF-16 code units."),
            location,
        )
    }

    pub fn int_too_large(max: u64, location: SyntaxLocation) -> Self {
        Self::past_limit(format!("`int` too large: more than {max} bits."), location)
    }

    /// Nesting too deep (past limit).
    #[doc(hidden)]
    pub fn nesting_too_deep(max: usize, location: SyntaxLocation) -> Self {
        Self::past_limit(
            format!("Nesting too deep: more than {max} levels."),
            location,
        )
    }
}

impl fmt::Display for SyntaxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let loc = self.location.to_string();
        if loc.is_empty() {
            f.write_str(&self.message)
        } else {
            write!(f, "{loc}: {}", self.message)
        }
    }
}

impl std::error::Error for SyntaxError {}

#[cfg(test)]
mod tests {
    use flan_util::FlanStringAtom;

    use super::{MAX_DEPTH, SyntaxError, SyntaxLocation};

    #[test]
    fn converts_syntax_error_to_runtime_error_preserving_ends_run() {
        let loc = SyntaxLocation::from_offset("abc\ndef", Some("in.fval1"), 5);
        let normal = SyntaxError::expected("a value", loc.clone());
        let rt = normal.into_runtime_error(Some("fval1")).unwrap();
        assert!(!rt.ends_run());
        assert!(rt.is_self_located());
        assert_eq!(
            rt.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("in.fval1:2:2: Expected a value.")
        );

        let limit = SyntaxError::nesting_too_deep(MAX_DEPTH, loc);
        let rt_limit = limit.into_runtime_error(Some("fval1")).unwrap();
        assert!(rt_limit.ends_run());
        assert!(rt_limit.is_self_located());
        assert_eq!(
            rt_limit
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("in.fval1:2:2: Nesting too deep: more than 512 levels.")
        );

        // `format_name` boundary: 1,024 code points succeeds; 1,025 returns
        // `ProblemError::SymbolTooLong` without panicking.
        let empty_err = crate::parse_value("", None).unwrap_err();
        let max_fmt = "a".repeat(flan_data_model::MAX_SYMBOL_LENGTH);
        assert!(empty_err.into_runtime_error(Some(&max_fmt)).is_ok());
        let too_long_fmt = "a".repeat(flan_data_model::MAX_SYMBOL_LENGTH + 1);
        assert_eq!(
            empty_err
                .into_runtime_error(Some(&too_long_fmt))
                .unwrap_err(),
            flan_data_model::ProblemError::SymbolTooLong
        );
    }

    #[test]
    fn formats_non_graphic_characters_in_unexpected_character_and_invalid_escape() {
        let loc = SyntaxLocation::default();
        // Unassigned code point U+0378 is non-graphic (`Cn`).
        assert_eq!(
            SyntaxError::unexpected_character('\u{0378}', loc.clone()).message,
            "Unexpected character: `\\u{378}`."
        );
        // Control and unassigned characters after `\` use `\u{...}`.
        assert_eq!(
            SyntaxError::invalid_escape('\t', loc.clone()).message,
            "Invalid escape: `\\\\u{9}`."
        );
        assert_eq!(
            SyntaxError::invalid_escape('\u{0378}', loc.clone()).message,
            "Invalid escape: `\\\\u{378}`."
        );
        // Graphic characters and ASCII space are shown literally.
        assert_eq!(
            SyntaxError::invalid_escape('q', loc.clone()).message,
            "Invalid escape: `\\q`."
        );
        assert_eq!(
            SyntaxError::invalid_escape(' ', loc.clone()).message,
            "Invalid escape: `\\ `."
        );
        // NBSP (Zs != ' ') and Private Use (Co) are non-graphic.
        assert_eq!(
            SyntaxError::unexpected_character('\u{00a0}', loc.clone()).message,
            "Unexpected character: `\\u{a0}`."
        );
        assert_eq!(
            SyntaxError::unexpected_character('\u{e000}', loc).message,
            "Unexpected character: `\\u{e000}`."
        );

        // Float with `_` before exponent sign, duplicate keys, keyword args,
        // and non-graphic paths follow #192 and #194.
        let e_float = crate::parse_value("1e_-5", None).unwrap_err();
        assert_eq!(e_float.to_string(), "1:1: Invalid number: `1e_`.");
        let e_dup = crate::parse_value(
            "{ \"a\\e\\u{0}\\u{d800}b\": 1, \"a\\e\\u{0, d800}b\": 2 }",
            None,
        )
        .unwrap_err();
        assert_eq!(
            e_dup.to_string(),
            "1:27: Duplicate key: `a\\e\\u{0,d800}b`."
        );
        let e_kw = crate::parse_value("#.m(\"a\\eb\": 1, \"a\\eb\": 2)", None).unwrap_err();
        assert_eq!(
            e_kw.to_string(),
            "1:16: Cannot give the keyword argument `a\\eb` twice."
        );
        let e_path = crate::parse_value(")", Some("a\u{9b}b")).unwrap_err();
        assert_eq!(e_path.to_string(), "a\\u{9b}b:1:1: Unmatched `)`.");
    }

    #[test]
    fn from_offset_handles_out_of_bounds_and_mid_char_offsets() {
        assert_eq!(
            SyntaxLocation::from_offset("ab", None, 5),
            SyntaxLocation {
                path: None,
                line: Some(1),
                column: Some(3),
            }
        );
        assert_eq!(
            SyntaxLocation::from_offset("€", None, 1),
            SyntaxLocation {
                path: None,
                line: Some(1),
                column: Some(1),
            }
        );
    }
}
