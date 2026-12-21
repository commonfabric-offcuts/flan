//! Iterative FVAL1 parser for single values and value series, ported from the
//! JS reference (`BaseParser`, `BaseValueParser`, and `Fval1Parser`).
//!
//! Uses an explicit container stack (for arrays, records, pickles including
//! parenthesized payloads, and messages) so inputs nested up to [`MAX_DEPTH`]
//! (512) levels never overflow the thread stack.

use std::collections::BTreeMap;
use std::collections::btree_map::Entry;

use flan_data_model::{
    FabricArray, FabricArrayBuilder, FabricMessage, FabricRecord, MAX_ARRAY_LENGTH,
    MAX_SYMBOL_LENGTH, QuantNumber, Value,
};
use flan_util::{
    Base64UrlError, Wtf8String, decode_base64url, decode_hex, is_identifier, is_tag, is_type_tag,
    is_unquoted_key, is_unquoted_pickle_tag,
};
use num_bigint::BigInt;

use crate::lexer::{Lexer, NumberValue, TagFlaw, Token, TokenKind, is_word_byte, unquoted_flaw};
use crate::syntax_error::{MAX_DEPTH, SyntaxError, SyntaxLocation};

/// Parses a single FVAL1 value from UTF-8 text.
pub fn parse_value(text: &str, path: Option<&str>) -> Result<Value, SyntaxError> {
    let mut lexer = Lexer::new(text, path);
    Parser::new(&mut lexer, true).parse_exactly_one()
}

/// Parses a single FVAL1 value from WTF-8 text, preserving unpaired surrogates
/// inside string literals and comments while locating any syntax error at its
/// original 1-based line and column.
pub fn parse_value_wtf8(text: &Wtf8String, path: Option<&str>) -> Result<Value, SyntaxError> {
    if let Some(utf8) = text.as_str() {
        return parse_value(utf8, path);
    }
    let cps: Vec<u32> = text.code_points().collect();
    let mut sanitized = String::with_capacity(text.as_bytes().len());
    // Per-line column expansions `(sanitized_end_col, added_cols)` so any
    // syntax error after an expanded lone surrogate maps back to its exact
    // original column.
    let mut line_shifts: Vec<(usize, usize, usize)> = Vec::new();
    let mut line = 1usize;
    let mut col = 1usize;
    let mut san_col = 1usize;
    let mut i = 0usize;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum ScanState {
        Normal,
        LineComment,
        BlockComment,
        SingleString,
        MultiString(usize),
    }

    let mut state = ScanState::Normal;
    let mut multi_line_start = false;
    let mut multi_seen_dash = false;

    while i < cps.len() {
        let cp = cps[i];
        let is_surrogate = (0xD800..=0xDFFF).contains(&cp);

        if cp == b'\r' as u32 {
            if state == ScanState::LineComment {
                state = ScanState::Normal;
            }
            sanitized.push('\r');
            if i + 1 < cps.len() && cps[i + 1] == b'\n' as u32 {
                sanitized.push('\n');
                i += 2;
            } else {
                i += 1;
            }
            line += 1;
            col = 1;
            san_col = 1;
            if matches!(state, ScanState::MultiString(_)) {
                multi_line_start = true;
                multi_seen_dash = false;
            }
            continue;
        }
        if cp == b'\n' as u32 {
            if state == ScanState::LineComment {
                state = ScanState::Normal;
            }
            sanitized.push('\n');
            i += 1;
            line += 1;
            col = 1;
            san_col = 1;
            if matches!(state, ScanState::MultiString(_)) {
                multi_line_start = true;
                multi_seen_dash = false;
            }
            continue;
        }

        match state {
            ScanState::Normal => {
                if is_surrogate {
                    return Err(SyntaxError::new(
                        format!("Unexpected character: `\\u{{{cp:x}}}`."),
                        SyntaxLocation {
                            path: path.map(str::to_string),
                            line: Some(line),
                            column: Some(col),
                        },
                    ));
                }
                if cp == b'/' as u32 && i + 1 < cps.len() && cps[i + 1] == b'/' as u32 {
                    sanitized.push_str("//");
                    i += 2;
                    col += 2;
                    san_col += 2;
                    state = ScanState::LineComment;
                    continue;
                }
                if cp == b'/' as u32 && i + 1 < cps.len() && cps[i + 1] == b'*' as u32 {
                    sanitized.push_str("/*");
                    i += 2;
                    col += 2;
                    san_col += 2;
                    state = ScanState::BlockComment;
                    continue;
                }
                if cp == b'"' as u32 {
                    let mut q = 0usize;
                    while i + q < cps.len() && cps[i + q] == b'"' as u32 {
                        q += 1;
                    }
                    if q >= 3 {
                        for _ in 0..q {
                            sanitized.push('"');
                        }
                        i += q;
                        col += q;
                        san_col += q;
                        state = ScanState::MultiString(q);
                        multi_line_start = false;
                        multi_seen_dash = false;
                        continue;
                    }
                    sanitized.push('"');
                    i += 1;
                    col += 1;
                    san_col += 1;
                    state = ScanState::SingleString;
                    continue;
                }
                sanitized.push(char::from_u32(cp).expect("non-surrogate Unicode scalar"));
                i += 1;
                col += 1;
                san_col += 1;
            }
            ScanState::LineComment => {
                if is_surrogate {
                    sanitized.push(' ');
                } else {
                    sanitized.push(char::from_u32(cp).expect("non-surrogate Unicode scalar"));
                }
                i += 1;
                col += 1;
                san_col += 1;
            }
            ScanState::BlockComment => {
                if cp == b'*' as u32 && i + 1 < cps.len() && cps[i + 1] == b'/' as u32 {
                    sanitized.push_str("*/");
                    i += 2;
                    col += 2;
                    san_col += 2;
                    state = ScanState::Normal;
                    continue;
                }
                if is_surrogate {
                    sanitized.push(' ');
                } else {
                    sanitized.push(char::from_u32(cp).expect("non-surrogate Unicode scalar"));
                }
                i += 1;
                col += 1;
                san_col += 1;
            }
            ScanState::SingleString => {
                if cp == b'\\' as u32 {
                    if i + 1 < cps.len() && (0xD800..=0xDFFF).contains(&cps[i + 1]) {
                        let bad = cps[i + 1];
                        return Err(SyntaxError::new(
                            format!("Invalid escape sequence: `\\\\u{{{bad:x}}}`."),
                            SyntaxLocation {
                                path: path.map(str::to_string),
                                line: Some(line),
                                column: Some(col),
                            },
                        ));
                    }
                    sanitized.push('\\');
                    i += 1;
                    col += 1;
                    san_col += 1;
                    if i < cps.len() && cps[i] != b'\n' as u32 && cps[i] != b'\r' as u32 {
                        sanitized
                            .push(char::from_u32(cps[i]).expect("non-surrogate Unicode scalar"));
                        i += 1;
                        col += 1;
                        san_col += 1;
                    }
                    continue;
                }
                if cp == b'"' as u32 {
                    sanitized.push('"');
                    i += 1;
                    col += 1;
                    san_col += 1;
                    state = ScanState::Normal;
                    continue;
                }
                if is_surrogate {
                    let esc = format!("\\u{{{cp:x}}}");
                    let added = esc.len() - 1;
                    sanitized.push_str(&esc);
                    san_col += esc.len();
                    line_shifts.push((line, san_col, added));
                    i += 1;
                    col += 1;
                    continue;
                }
                sanitized.push(char::from_u32(cp).expect("non-surrogate Unicode scalar"));
                i += 1;
                col += 1;
                san_col += 1;
            }
            ScanState::MultiString(quote_count) => {
                if multi_line_start && cp == b' ' as u32 && !multi_seen_dash {
                    sanitized.push(' ');
                    i += 1;
                    col += 1;
                    san_col += 1;
                    continue;
                }
                if multi_line_start && cp == b'-' as u32 && !multi_seen_dash {
                    sanitized.push('-');
                    i += 1;
                    col += 1;
                    san_col += 1;
                    multi_seen_dash = true;
                    continue;
                }
                if multi_line_start && cp == b'"' as u32 {
                    let mut q = 0usize;
                    while i + q < cps.len() && cps[i + q] == b'"' as u32 {
                        q += 1;
                    }
                    for _ in 0..q {
                        sanitized.push('"');
                    }
                    i += q;
                    col += q;
                    san_col += q;
                    multi_line_start = false;
                    if q == quote_count {
                        state = ScanState::Normal;
                    }
                    continue;
                }
                multi_line_start = false;
                if cp == b'\\' as u32 {
                    if i + 1 < cps.len() && (0xD800..=0xDFFF).contains(&cps[i + 1]) {
                        let bad = cps[i + 1];
                        return Err(SyntaxError::new(
                            format!("Invalid escape sequence: `\\\\u{{{bad:x}}}`."),
                            SyntaxLocation {
                                path: path.map(str::to_string),
                                line: Some(line),
                                column: Some(col),
                            },
                        ));
                    }
                    sanitized.push('\\');
                    i += 1;
                    col += 1;
                    san_col += 1;
                    if i < cps.len() && cps[i] != b'\n' as u32 && cps[i] != b'\r' as u32 {
                        sanitized
                            .push(char::from_u32(cps[i]).expect("non-surrogate Unicode scalar"));
                        i += 1;
                        col += 1;
                        san_col += 1;
                    }
                    continue;
                }
                if is_surrogate {
                    let esc = format!("\\u{{{cp:x}}}");
                    let added = esc.len() - 1;
                    sanitized.push_str(&esc);
                    san_col += esc.len();
                    line_shifts.push((line, san_col, added));
                    i += 1;
                    col += 1;
                    continue;
                }
                sanitized.push(char::from_u32(cp).expect("non-surrogate Unicode scalar"));
                i += 1;
                col += 1;
                san_col += 1;
            }
        }
    }

    parse_value(&sanitized, path).map_err(|mut err| {
        if let (Some(err_line), Some(err_col)) = (err.location.line, err.location.column) {
            let mut subtract = 0usize;
            for &(sline, send_col, added) in &line_shifts {
                if sline == err_line && err_col >= send_col {
                    subtract += added;
                }
            }
            if subtract > 0 {
                err.location.column = Some(err_col.saturating_sub(subtract).max(1));
            }
        }
        err
    })
}

/// Parses a single FVAL1 value from raw UTF-8 bytes, reporting invalid UTF-8
/// byte offsets and line/column locations.
pub fn parse_value_bytes(bytes: &[u8], path: Option<&str>) -> Result<Value, SyntaxError> {
    let text = decode_utf8(bytes, path)?;
    parse_value(text, path)
}

/// Parses a series of zero or more FVAL1 values from UTF-8 text.
///
/// Unlike the JavaScript reference's generator (`Fval1Parser.parseStream`),
/// which yields earlier values before failing on a later syntax error, this
/// function parses the entire input and returns either all values or the error.
pub fn parse_series(text: &str, path: Option<&str>) -> Result<Vec<Value>, SyntaxError> {
    let mut lexer = Lexer::new(text, path);
    Parser::new(&mut lexer, true).parse_all()
}

/// Parses a series of zero or more FVAL1 values from raw UTF-8 bytes.
///
/// Returns either all parsed values or the first error encountered (see
/// [`parse_series`]).
pub fn parse_series_bytes(bytes: &[u8], path: Option<&str>) -> Result<Vec<Value>, SyntaxError> {
    let text = decode_utf8(bytes, path)?;
    parse_series(text, path)
}

/// Parses `#0x[...]` (after `#`) using Flan's broad hash-tag rules and a
/// custom fallback tokenizer (such as Flan's `StatementLexer`) for reporting
/// unexpected tokens.
pub fn parse_hex_form_broad_with(
    lexer: &mut Lexer<'_>,
    fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
) -> Result<Value, SyntaxError> {
    Parser::new(lexer, false).parse_hex_form_rest_with(fallback)
}

/// Parses `#base64[...]` (after `#base64`) using Flan's broad hash-tag rules
/// and a custom fallback tokenizer for reporting unexpected tokens.
pub fn parse_base64_form_broad_with(
    lexer: &mut Lexer<'_>,
    fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
) -> Result<Value, SyntaxError> {
    Parser::new(lexer, false).parse_digits_form_rest_with(false, fallback)
}

/// Parses a tag token under Flan's broad tag rules (`LanguageValueParser._impl_checkTag`).
pub fn parse_broad_tag(
    lexer: &mut Lexer<'_>,
    token: &Token,
    kind: TagKind,
) -> Result<Wtf8String, SyntaxError> {
    Parser::new(lexer, false).tag_from(token, kind)
}

/// Converts a scanned [`TokenKind::Number`] token to a `Value::Int` or
/// `Value::Float`, enforcing `MAX_INT_BITS` and IEEE 754 range checks.
pub fn value_from_number_token(lexer: &mut Lexer<'_>, token: &Token) -> Result<Value, SyntaxError> {
    Parser::new(lexer, false).value_from_number(token)
}

/// Returns `true` if `lexer` is positioned directly at the `#<word>` form
/// `word` (not followed by a word char, `@`, or `.` + word char).
pub fn word_form_ahead(lexer: &Lexer<'_>, word: &str) -> bool {
    if !lexer.starts_with(word) {
        return false;
    }
    let after = lexer.peek_byte_at(word.len());
    if after.is_some_and(is_word_byte) || after == Some(b'@') {
        return false;
    }
    if after == Some(b'.') && lexer.peek_byte_at(word.len() + 1).is_some_and(is_word_byte) {
        return false;
    }
    true
}

fn decode_utf8<'a>(bytes: &'a [u8], path: Option<&str>) -> Result<&'a str, SyntaxError> {
    match std::str::from_utf8(bytes) {
        Ok(s) => Ok(s),
        Err(err) => {
            let offset = err.valid_up_to();
            let valid_prefix = std::str::from_utf8(&bytes[..offset]).expect("valid UTF-8 prefix");
            let loc = SyntaxLocation::from_offset(valid_prefix, path, offset);
            Err(SyntaxError::invalid_utf8(offset, loc))
        }
    }
}

/// Kind of tag being validated (`pickle`, `hash`, or `quant` unit).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TagKind {
    /// Pickle tag (`#Tag@1`).
    Pickle,
    /// Hash algorithm tag (`#0x[tag: ...]`, `#base64[tag: ...]`).
    Hash,
    /// Quant unit (`#quant[unit: ...]`).
    QuantUnit,
}

enum ValueFrame {
    Array {
        depth: usize,
        builder: FabricArrayBuilder,
    },
    Record {
        depth: usize,
        entries: BTreeMap<Wtf8String, Value>,
        first_duplicate: Option<(Wtf8String, usize)>,
        pending_key: Option<(Wtf8String, usize)>,
    },
    Pickle {
        depth: usize,
        tag: Wtf8String,
        close_paren: bool,
    },
    Message {
        depth: usize,
        open_pos: usize,
        name: Wtf8String,
        args: Vec<Value>,
        keywords: Vec<(Wtf8String, Value)>,
        pending_key: Option<Wtf8String>,
    },
}

impl ValueFrame {
    fn depth(&self) -> usize {
        match self {
            Self::Array { depth, .. }
            | Self::Record { depth, .. }
            | Self::Pickle { depth, .. }
            | Self::Message { depth, .. } => *depth,
        }
    }
}

enum StepResult {
    Done(Value),
    ParseNext(Token),
}

struct Parser<'b, 'a> {
    lexer: &'b mut Lexer<'a>,
    strict_fval1: bool,
}

impl<'b, 'a> Parser<'b, 'a> {
    fn new(lexer: &'b mut Lexer<'a>, strict_fval1: bool) -> Self {
        Self {
            lexer,
            strict_fval1,
        }
    }

    #[inline]
    fn src(&self) -> &'a str {
        self.lexer.src()
    }

    #[cold]
    fn location_at(&self, pos: usize) -> SyntaxLocation {
        self.lexer.location_at(pos)
    }

    #[cold]
    fn mismatch(&self, token: &Token, what: &str) -> SyntaxError {
        match token.kind {
            TokenKind::End => SyntaxError::expected(what, self.location_at(token.pos)),
            _ => SyntaxError::unexpected_token(
                token.text(self.src()).unwrap_or(""),
                what,
                self.location_at(token.pos),
            ),
        }
    }

    fn expect_punctuation(&mut self, ch: u8, what: Option<&str>) -> Result<Token, SyntaxError> {
        let tok = self.lexer.next_value_token()?;
        if !tok.is_punctuation(ch) {
            let expected = match what {
                Some(w) => w.to_string(),
                None => format!("`{}`", ch as char),
            };
            return Err(self.mismatch(&tok, &expected));
        }
        Ok(tok)
    }

    fn consume_punctuation(&mut self, ch: u8) -> Result<bool, SyntaxError> {
        let peek = self.lexer.peek_value_token()?;
        if peek.is_punctuation(ch) {
            self.lexer.next_value_token()?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    fn after_comma(&self, comma: &Token, after: Token, closer: u8) -> Result<Token, SyntaxError> {
        if after.is_punctuation(closer) {
            return Err(SyntaxError::trailing_comma(self.location_at(comma.pos)));
        }
        Ok(after)
    }

    // -----------------------------------------------------------------------
    // Fval1Parser document level
    // -----------------------------------------------------------------------

    fn parse_exactly_one(&mut self) -> Result<Value, SyntaxError> {
        let (first, _prefixed) = self.top_level_token()?;
        if first.kind == TokenKind::End {
            return Err(SyntaxError::no_value(self.location_at(first.pos)));
        }
        let value = self.value_from(first)?;
        let next = self.lexer.next_value_token()?;
        if next.kind != TokenKind::End {
            let text = next.text(self.src()).unwrap_or("");
            let loc = self.location_at(next.pos);
            return Err(if next.is_closer() {
                SyntaxError::unmatched_closer(text, loc)
            } else {
                SyntaxError::unexpected_token_after(text, "the value", loc)
            });
        }
        Ok(value)
    }

    fn parse_all(&mut self) -> Result<Vec<Value>, SyntaxError> {
        let mut values = Vec::new();
        loop {
            let (first, prefixed) = self.top_level_token()?;
            if first.kind == TokenKind::End {
                if prefixed {
                    return Err(SyntaxError::no_value(self.location_at(first.pos)));
                }
                return Ok(values);
            }
            values.push(self.value_from(first)?);
        }
    }

    fn top_level_token(&mut self) -> Result<(Token, bool), SyntaxError> {
        let tok = self.lexer.next_value_token()?;
        if !matches!(tok.kind, TokenKind::Word { .. }) {
            return Ok((tok, false));
        }

        // Format prefix: word immediately followed by `:` with no whitespace.
        if self.lexer.peek_byte() == Some(b':') && self.lexer.pos() == tok.end {
            assert!(self.lexer.try_advance(1), "expected `:` after format word");
            let word = tok.text(self.src()).unwrap_or("");
            if word != "fval1" {
                return Err(SyntaxError::unknown_format_prefix(
                    &format!("{word}:"),
                    self.location_at(tok.pos),
                ));
            }
            return Ok((self.lexer.next_value_token()?, true));
        }

        Ok((tok, false))
    }

    // -----------------------------------------------------------------------
    // Iterative container loop (`BaseValueParser.#valueFrom`)
    // -----------------------------------------------------------------------

    fn value_from(&mut self, mut token: Token) -> Result<Value, SyntaxError> {
        let mut stack: Vec<ValueFrame> = Vec::new();

        loop {
            let mut step = self.begin_value(token, &mut stack)?;
            loop {
                match step {
                    StepResult::ParseNext(next_tok) => {
                        token = next_tok;
                        break;
                    }
                    StepResult::Done(val) => {
                        let Some(frame) = stack.pop() else {
                            return Ok(val);
                        };
                        step = self.feed_frame(frame, val, &mut stack)?;
                    }
                }
            }
        }
    }

    fn depth_of(&self, open_pos: usize, stack: &[ValueFrame]) -> Result<usize, SyntaxError> {
        let Some(outer) = stack.last() else {
            return Ok(1);
        };
        let outer_depth = outer.depth();
        if outer_depth == MAX_DEPTH {
            return Err(SyntaxError::nesting_too_deep(
                MAX_DEPTH,
                self.location_at(open_pos),
            ));
        }
        Ok(outer_depth + 1)
    }

    fn begin_value(
        &mut self,
        token: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        if let Some(leaf) = self.leaf_from(&token)? {
            return Ok(StepResult::Done(leaf));
        }

        match token.kind {
            TokenKind::Punctuation(b'[') => self.begin_array(token, stack),
            TokenKind::Punctuation(b'{') => self.begin_record(token, stack),
            TokenKind::Punctuation(b'#') => self.begin_hash_form(token, stack),
            TokenKind::Word { .. } => Err(SyntaxError::unexpected_word(
                token.text(self.src()).unwrap_or(""),
                self.location_at(token.pos),
            )),
            _ => {
                if stack.is_empty() && token.is_closer() {
                    return Err(SyntaxError::unmatched_closer(
                        token.text(self.src()).unwrap_or(""),
                        self.location_at(token.pos),
                    ));
                }
                Err(self.mismatch(&token, "a value"))
            }
        }
    }

    fn feed_frame(
        &mut self,
        frame: ValueFrame,
        value: Value,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        match frame {
            ValueFrame::Array { depth, mut builder } => {
                builder.push_value(value).map_err(|_| {
                    SyntaxError::array_too_long(
                        MAX_ARRAY_LENGTH,
                        self.location_at(self.lexer.pos()),
                    )
                })?;
                let sep = self.lexer.next_value_token()?;
                if sep.is_punctuation(b']') {
                    return Ok(StepResult::Done(Value::Array(builder.build())));
                }
                if !sep.is_punctuation(b',') {
                    return Err(self.mismatch(&sep, "`,` or `]`"));
                }
                let next = self.lexer.next_value_token()?;
                let next = self.after_comma(&sep, next, b']')?;
                self.array_item_at(depth, builder, next, stack)
            }
            ValueFrame::Record {
                depth,
                mut entries,
                mut first_duplicate,
                pending_key,
            } => {
                let (key, key_pos) = pending_key.expect("record frame waiting for value has key");
                insert_record_entry(&mut entries, &mut first_duplicate, key, key_pos, value);
                let sep = self.lexer.next_value_token()?;
                if sep.is_punctuation(b'}') {
                    return self
                        .finish_record(entries, first_duplicate)
                        .map(StepResult::Done);
                }
                if !sep.is_punctuation(b',') {
                    return Err(self.mismatch(&sep, "`,` or `}`"));
                }
                let next = self.lexer.next_in_tag_place()?;
                let next = self.after_comma(&sep, next, b'}')?;
                self.record_entry_at(depth, entries, first_duplicate, next, stack)
            }
            ValueFrame::Pickle {
                tag, close_paren, ..
            } => {
                if close_paren {
                    self.expect_punctuation(b')', None)?;
                }
                let pickle = Value::pickle(tag, value)
                    .expect("pickle tag already validated within MAX_SYMBOL_LENGTH");
                Ok(StepResult::Done(pickle))
            }
            ValueFrame::Message {
                depth,
                open_pos,
                name,
                mut args,
                mut keywords,
                pending_key,
            } => {
                match pending_key {
                    None => args.push(value),
                    Some(k) => keywords.push((k, value)),
                }
                let sep = self.lexer.next_value_token()?;
                if sep.is_punctuation(b')') {
                    return self
                        .finish_message(open_pos, name, args, keywords)
                        .map(StepResult::Done);
                }
                if !sep.is_punctuation(b',') {
                    return Err(self.mismatch(&sep, "`,` or `)`"));
                }
                let next = self.lexer.next_value_token()?;
                let next = self.after_comma(&sep, next, b')')?;
                self.message_arg_at(depth, open_pos, name, args, keywords, next, stack)
            }
        }
    }

    // -----------------------------------------------------------------------
    // Arrays
    // -----------------------------------------------------------------------

    fn begin_array(
        &mut self,
        open: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        let depth = self.depth_of(open.pos, stack)?;
        let token = self.lexer.next_value_token()?;
        if token.is_punctuation(b']') {
            return Ok(StepResult::Done(Value::Array(FabricArray::empty())));
        }
        self.array_item_at(depth, FabricArrayBuilder::new(), token, stack)
    }

    fn array_item_at(
        &mut self,
        depth: usize,
        mut builder: FabricArrayBuilder,
        mut token: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        loop {
            if builder.len() == MAX_ARRAY_LENGTH {
                return Err(SyntaxError::array_too_long(
                    MAX_ARRAY_LENGTH,
                    self.location_at(token.pos),
                ));
            }

            if matches!(token.kind, TokenKind::Word { .. })
                && token.text(self.src()).unwrap_or("") == "hole"
            {
                let count = self.parse_hole_run_rest(builder.len())?;
                builder
                    .push_holes(count)
                    .expect("hole count already checked");
            } else if let Some(leaf) = self.leaf_from(&token)? {
                builder.push_value(leaf).expect("length already checked");
            } else {
                stack.push(ValueFrame::Array { depth, builder });
                return Ok(StepResult::ParseNext(token));
            }

            let sep = self.lexer.next_value_token()?;
            if sep.is_punctuation(b']') {
                return Ok(StepResult::Done(Value::Array(builder.build())));
            }
            if !sep.is_punctuation(b',') {
                return Err(self.mismatch(&sep, "`,` or `]`"));
            }
            let next = self.lexer.next_value_token()?;
            token = self.after_comma(&sep, next, b']')?;
        }
    }

    fn parse_hole_run_rest(&mut self, current_len: usize) -> Result<u64, SyntaxError> {
        if !self.consume_punctuation(b'*')? {
            return Ok(1);
        }

        let count_tok = self.lexer.next_value_token()?;
        let num = match &count_tok.kind {
            TokenKind::Number(NumberValue::Deferred) => self
                .lexer
                .classify_number(count_tok.text(self.src()).unwrap_or(""), count_tok.pos)?,
            TokenKind::Number(n) => n.clone(),
            _ => return Err(self.mismatch(&count_tok, "a number")),
        };

        match num {
            NumberValue::Invalid => Err(SyntaxError::invalid_number(
                count_tok.text(self.src()).unwrap_or(""),
                self.location_at(count_tok.pos),
            )),
            NumberValue::Float(_) => Err(SyntaxError::hole_count_not_positive(
                self.location_at(count_tok.pos),
            )),
            NumberValue::Int(n) => {
                if n <= BigInt::from(0) {
                    return Err(SyntaxError::hole_count_not_positive(
                        self.location_at(count_tok.pos),
                    ));
                }
                let remaining = (MAX_ARRAY_LENGTH - current_len) as u64;
                if n > BigInt::from(remaining) {
                    return Err(SyntaxError::array_too_long(
                        MAX_ARRAY_LENGTH,
                        self.location_at(count_tok.pos),
                    ));
                }
                let count = u64::try_from(&n).expect("checked <= u32::MAX");
                Ok(count)
            }
            NumberValue::Deferred => unreachable!(),
        }
    }

    // -----------------------------------------------------------------------
    // Records
    // -----------------------------------------------------------------------

    fn begin_record(
        &mut self,
        open: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        let depth = self.depth_of(open.pos, stack)?;
        let token = self.lexer.next_in_tag_place()?;
        if token.is_punctuation(b'}') {
            return Ok(StepResult::Done(Value::Record(FabricRecord::empty())));
        }
        self.record_entry_at(depth, BTreeMap::new(), None, token, stack)
    }

    fn record_entry_at(
        &mut self,
        depth: usize,
        mut entries: BTreeMap<Wtf8String, Value>,
        mut first_duplicate: Option<(Wtf8String, usize)>,
        mut token: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        loop {
            let key_pos = token.pos;
            let key = self.record_key_from(&token)?;
            self.expect_punctuation(b':', None)?;

            let first = self.lexer.next_value_token()?;
            if let Some(leaf) = self.leaf_from(&first)? {
                insert_record_entry(&mut entries, &mut first_duplicate, key, key_pos, leaf);
            } else {
                stack.push(ValueFrame::Record {
                    depth,
                    entries,
                    first_duplicate,
                    pending_key: Some((key, key_pos)),
                });
                return Ok(StepResult::ParseNext(first));
            }

            let sep = self.lexer.next_value_token()?;
            if sep.is_punctuation(b'}') {
                return self
                    .finish_record(entries, first_duplicate)
                    .map(StepResult::Done);
            }
            if !sep.is_punctuation(b',') {
                return Err(self.mismatch(&sep, "`,` or `}`"));
            }
            let next = self.lexer.next_in_tag_place()?;
            token = self.after_comma(&sep, next, b'}')?;
        }
    }

    fn finish_record(
        &self,
        entries: BTreeMap<Wtf8String, Value>,
        first_duplicate: Option<(Wtf8String, usize)>,
    ) -> Result<Value, SyntaxError> {
        if let Some((key, key_pos)) = first_duplicate {
            return Err(SyntaxError::duplicate_key(&key, self.location_at(key_pos)));
        }
        let rec = FabricRecord::from_map(entries).expect("record keys already validated");
        Ok(Value::Record(rec))
    }

    fn record_key_from(&self, token: &Token) -> Result<Wtf8String, SyntaxError> {
        match &token.kind {
            TokenKind::String(s) => self.check_symbol_len(s, token.pos),
            TokenKind::Word { is_identifier } => {
                let text = token.text(self.src()).unwrap_or("");
                if *is_identifier {
                    return Ok(Wtf8String::from(text));
                }
                if is_unquoted_key(text) {
                    return self.check_symbol_len(&Wtf8String::from(text), token.pos);
                }
                Err(SyntaxError::invalid_record_key(
                    text,
                    self.location_at(token.pos),
                ))
            }
            TokenKind::Number(_) => {
                let text = token.text(self.src()).unwrap_or("");
                if is_unquoted_key(text) {
                    return self.check_symbol_len(&Wtf8String::from(text), token.pos);
                }
                Err(SyntaxError::invalid_record_key(
                    text,
                    self.location_at(token.pos),
                ))
            }
            _ => Err(self.mismatch(token, "a record key")),
        }
    }

    // -----------------------------------------------------------------------
    // `#` forms: `#0x[...]`, `#base64[...]`, `#quant[...]`, `#.<name>(...)`,
    // `#<tag>...`
    // -----------------------------------------------------------------------

    fn begin_hash_form(
        &mut self,
        hash: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        if self.lexer.peek_byte().is_some_and(|b| b.is_ascii_digit()) {
            return self.parse_hex_form_rest().map(StepResult::Done);
        }

        if self.lexer.peek_byte() == Some(b'.') && self.lexer.peek_byte_at(1) != Some(b'.') {
            return self.begin_message(hash, stack);
        }

        if self.word_form_ahead("base64") {
            assert!(self.lexer.try_advance(6), "expected `base64` word");
            return self.parse_digits_form_rest(false).map(StepResult::Done);
        }

        if self.word_form_ahead("quant") {
            assert!(self.lexer.try_advance(5), "expected `quant` word");
            return self.parse_quant_rest().map(StepResult::Done);
        }

        self.begin_pickle(hash, stack)
    }

    fn word_form_ahead(&self, word: &str) -> bool {
        word_form_ahead(self.lexer, word)
    }

    fn expect_adjacent(&mut self, expected_pos: usize, what: &str) -> Result<(), SyntaxError> {
        let peek = self.lexer.peek_value_token()?;
        if peek.pos != expected_pos {
            return Err(SyntaxError::expected(what, self.location_at(expected_pos)));
        }
        Ok(())
    }

    fn parse_hex_form_rest(&mut self) -> Result<Value, SyntaxError> {
        self.parse_hex_form_rest_with(&mut crate::lexer::default_digit_fallback)
    }

    fn parse_hex_form_rest_with(
        &mut self,
        fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Value, SyntaxError> {
        if !self.lexer.starts_with("0x") || self.lexer.peek_byte_at(2).is_some_and(is_word_byte) {
            let pos = self.lexer.pos();
            let run = self.lexer.scan_word_chars_slice();
            return Err(SyntaxError::invalid_tag(run, self.location_at(pos)));
        }
        assert!(self.lexer.try_advance(2), "expected `0x` prefix");
        self.parse_digits_form_rest_with(true, fallback)
    }

    fn parse_digits_form_rest(&mut self, is_hex: bool) -> Result<Value, SyntaxError> {
        self.parse_digits_form_rest_with(is_hex, &mut crate::lexer::default_digit_fallback)
    }

    fn parse_digits_form_rest_with(
        &mut self,
        is_hex: bool,
        fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Value, SyntaxError> {
        self.expect_punctuation(b'[', None)?;
        let lead = if is_hex {
            self.lexer.next_hex_lead_with(fallback)?
        } else {
            self.lexer.next_base64_lead_with(fallback)?
        };

        let mut tag: Option<Wtf8String> = None;
        match lead.kind {
            TokenKind::HexRun | TokenKind::Base64Run | TokenKind::TagRun => {
                self.lexer.skip_whitespace()?;
                if self.lexer.peek_byte() == Some(b':') {
                    assert!(self.lexer.try_advance(1), "expected `:` after hash tag");
                    tag = Some(self.tag_from(&lead, TagKind::Hash)?);
                }
            }
            TokenKind::String(_) => {
                tag = Some(self.tag_from(&lead, TagKind::Hash)?);
                self.expect_punctuation_with(b':', true, fallback)?;
            }
            _ => {
                if !lead.is_punctuation(b']') {
                    let what = if is_hex {
                        "hex digits, a tag, or `]`"
                    } else {
                        "base64 digits, a tag, or `]`"
                    };
                    return Err(self.mismatch(&lead, what));
                }
            }
        }

        let first = if tag.is_none() { Some(lead) } else { None };
        let bytes = if is_hex {
            self.parse_hex_digits_with(first, fallback)?
        } else {
            self.parse_base64_digits_with(first, fallback)?
        };

        match tag {
            None => Ok(Value::blob(bytes)),
            Some(t) => Ok(Value::hash(t, bytes).expect("hash tag already validated")),
        }
    }

    fn expect_punctuation_with(
        &mut self,
        ch: u8,
        after_operand: bool,
        fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Token, SyntaxError> {
        self.lexer.skip_whitespace()?;
        let start = self.lexer.pos();
        let tok = fallback(self.lexer, start, after_operand)?;
        if tok.is_punctuation(ch) {
            Ok(tok)
        } else {
            let expected = format!("`{}`", ch as char);
            Err(self.mismatch(&tok, &expected))
        }
    }

    fn parse_hex_digits_with(
        &mut self,
        mut lead: Option<Token>,
        fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Vec<u8>, SyntaxError> {
        let mut digits = String::new();
        let mut first_pos: Option<usize> = None;

        loop {
            let tok = match lead.take() {
                Some(t) => t,
                None => self.lexer.next_hex_token_with(fallback)?,
            };
            if tok.is_punctuation(b']') {
                break;
            }
            if tok.kind != TokenKind::HexRun {
                return Err(self.mismatch(&tok, "hex digits or `]`"));
            }
            let run = tok.text(self.src()).unwrap_or("");
            if first_pos.is_none() {
                first_pos = Some(tok.pos);
            }
            if !run.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(SyntaxError::invalid_hex_digits(
                    run,
                    self.location_at(tok.pos),
                ));
            }
            digits.push_str(run);
        }

        if !digits.len().is_multiple_of(2) {
            return Err(SyntaxError::odd_hex_digits(
                &digits,
                self.location_at(first_pos.expect("non-empty digits")),
            ));
        }

        Ok(decode_hex(&digits).expect("validated even hex digits"))
    }

    fn parse_base64_digits_with(
        &mut self,
        mut lead: Option<Token>,
        fallback: &mut dyn FnMut(&mut Lexer<'_>, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Vec<u8>, SyntaxError> {
        let mut digits = String::new();
        let mut first_pos: Option<usize> = None;
        let mut standard_char: Option<char> = None;
        let mut padded = false;

        loop {
            let tok = match lead.take() {
                Some(t) => t,
                None => self.lexer.next_base64_token_with(fallback)?,
            };
            if tok.is_punctuation(b']') {
                break;
            }
            if tok.kind != TokenKind::Base64Run {
                return Err(self.mismatch(&tok, "base64 digits or `]`"));
            }
            let run = tok.text(self.src()).unwrap_or("");
            if first_pos.is_none() {
                first_pos = Some(tok.pos);
            }
            for b in run.bytes() {
                if standard_char.is_none() && (b == b'+' || b == b'/') {
                    standard_char = Some(b as char);
                } else if b == b'=' {
                    padded = true;
                }
            }
            digits.push_str(run);
        }

        let Some(err_pos) = first_pos else {
            return Ok(Vec::new());
        };

        // Exact JS error precedence: standard base64 char, padding, length,
        // non-canonical leftover bits.
        if let Some(ch) = standard_char {
            return Err(SyntaxError::base64_payload_standard_character(
                ch,
                self.location_at(err_pos),
            ));
        }
        if padded {
            return Err(SyntaxError::base64_payload_padded(
                self.location_at(err_pos),
            ));
        }

        match decode_base64url(&digits) {
            Ok(bytes) => Ok(bytes),
            Err(Base64UrlError::BadLength) => Err(SyntaxError::base64_payload_bad_length(
                self.location_at(err_pos),
            )),
            Err(Base64UrlError::NonCanonical) => Err(SyntaxError::base64_payload_non_canonical(
                self.location_at(err_pos),
            )),
            Err(Base64UrlError::BadCharacter(_)) => {
                unreachable!("tokenizer only emits base64url + `+`, `/`, `=`")
            }
        }
    }

    fn parse_quant_rest(&mut self) -> Result<Value, SyntaxError> {
        self.expect_punctuation(b'[', None)?;
        let unit_tok = self.lexer.next_in_tag_place()?;
        let unit = self.tag_from(&unit_tok, TagKind::QuantUnit)?;
        self.expect_punctuation(b':', None)?;

        let num_tok = self.lexer.next_value_token()?;
        let qval = match &num_tok.kind {
            TokenKind::Number(_) => match self.value_from_number(&num_tok)? {
                Value::Int(n) => QuantNumber::Int(n),
                Value::Float(x) => QuantNumber::Float(x),
                _ => unreachable!(),
            },
            TokenKind::Word { .. } => match num_tok.text(self.src()).unwrap_or("") {
                "infinity" => QuantNumber::Float(f64::INFINITY),
                "nan" => QuantNumber::Float(f64::NAN),
                _ => return Err(self.mismatch(&num_tok, "a number")),
            },
            _ => return Err(self.mismatch(&num_tok, "a number")),
        };

        self.expect_punctuation(b']', None)?;
        Ok(Value::quant(unit, qval).expect("quant unit already validated"))
    }

    // -----------------------------------------------------------------------
    // Pickles (iterative for both `#T@1 [...]`/`#T@1 {...}` and `#T@1(...)`)
    // -----------------------------------------------------------------------

    fn begin_pickle(
        &mut self,
        hash: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        let depth = self.depth_of(hash.pos, stack)?;
        self.expect_adjacent(hash.end, "a tag")?;
        let tag_tok = self.lexer.next_value_token()?;
        let tag = self.tag_from(&tag_tok, TagKind::Pickle)?;

        let open = self.lexer.next_value_token()?;
        if open.is_punctuation(b'[') || open.is_punctuation(b'{') {
            stack.push(ValueFrame::Pickle {
                depth,
                tag,
                close_paren: false,
            });
            return Ok(StepResult::ParseNext(open));
        }
        if open.is_punctuation(b'(') {
            let payload_tok = self.lexer.next_value_token()?;
            stack.push(ValueFrame::Pickle {
                depth,
                tag,
                close_paren: true,
            });
            return Ok(StepResult::ParseNext(payload_tok));
        }
        Err(self.mismatch(&open, "`(`, `[`, or `{`"))
    }

    // -----------------------------------------------------------------------
    // Messages (`#.<name>(...)`)
    // -----------------------------------------------------------------------

    fn begin_message(
        &mut self,
        hash: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        let depth = self.depth_of(hash.pos, stack)?;
        assert!(self.lexer.try_advance(1), "expected `.` after `#`");
        self.expect_adjacent(hash.end + 1, "a message name")?;
        let name_tok = self.lexer.next_value_token()?;
        let name = self.message_name_from(&name_tok)?;
        let open = self.expect_punctuation(b'(', None)?;

        // The argument list is a nesting level of its own, located at `(`.
        if depth == MAX_DEPTH {
            return Err(SyntaxError::nesting_too_deep(
                MAX_DEPTH,
                self.location_at(open.pos),
            ));
        }

        let token = self.lexer.next_value_token()?;
        if token.is_punctuation(b')') {
            return self
                .finish_message(hash.pos, name, Vec::new(), Vec::new())
                .map(StepResult::Done);
        }

        self.message_arg_at(
            depth + 1,
            hash.pos,
            name,
            Vec::new(),
            Vec::new(),
            token,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn message_arg_at(
        &mut self,
        depth: usize,
        open_pos: usize,
        name: Wtf8String,
        mut args: Vec<Value>,
        mut keywords: Vec<(Wtf8String, Value)>,
        mut token: Token,
        stack: &mut Vec<ValueFrame>,
    ) -> Result<StepResult, SyntaxError> {
        loop {
            let mut key: Option<Wtf8String> = None;
            let first = if matches!(token.kind, TokenKind::Word { .. } | TokenKind::String(_))
                && self.lexer.peek_value_token()?.is_punctuation(b':')
            {
                key = Some(self.message_name_from(&token)?);
                self.lexer.next_value_token()?; // `:`
                self.lexer.next_value_token()?
            } else if !keywords.is_empty() {
                return Err(SyntaxError::positional_after_keyword(
                    self.location_at(token.pos),
                ));
            } else {
                token
            };

            if let Some(leaf) = self.leaf_from(&first)? {
                match key {
                    None => args.push(leaf),
                    Some(k) => keywords.push((k, leaf)),
                }
            } else {
                stack.push(ValueFrame::Message {
                    depth,
                    open_pos,
                    name,
                    args,
                    keywords,
                    pending_key: key,
                });
                return Ok(StepResult::ParseNext(first));
            }

            let sep = self.lexer.next_value_token()?;
            if sep.is_punctuation(b')') {
                return self
                    .finish_message(open_pos, name, args, keywords)
                    .map(StepResult::Done);
            }
            if !sep.is_punctuation(b',') {
                return Err(self.mismatch(&sep, "`,` or `)`"));
            }
            let next = self.lexer.next_value_token()?;
            token = self.after_comma(&sep, next, b')')?;
        }
    }

    fn finish_message(
        &self,
        open_pos: usize,
        name: Wtf8String,
        args: Vec<Value>,
        keywords: Vec<(Wtf8String, Value)>,
    ) -> Result<Value, SyntaxError> {
        let mut kw_map = BTreeMap::new();
        for (k, v) in keywords {
            match kw_map.entry(k) {
                Entry::Occupied(occ) => {
                    return Err(SyntaxError::keyword_arg_twice(
                        occ.key(),
                        self.location_at(open_pos),
                    ));
                }
                Entry::Vacant(vac) => {
                    vac.insert(v);
                }
            }
        }
        let rec = FabricRecord::from_map(kw_map).expect("keyword keys already validated");
        let arg_arr = FabricArray::from_values(args).map_err(|_| {
            SyntaxError::array_too_long(MAX_ARRAY_LENGTH, self.location_at(open_pos))
        })?;
        let msg = FabricMessage::new(name, arg_arr, rec)
            .expect("message name and hole-free args already validated");
        Ok(Value::message(msg))
    }

    fn message_name_from(&self, token: &Token) -> Result<Wtf8String, SyntaxError> {
        match &token.kind {
            TokenKind::Word {
                is_identifier: is_id,
            } => {
                let text = token.text(self.src()).unwrap_or("");
                if *is_id || is_identifier(text) {
                    Ok(Wtf8String::from(text))
                } else {
                    Err(SyntaxError::not_identifier(
                        text,
                        self.location_at(token.pos),
                    ))
                }
            }
            TokenKind::String(s) => self.check_symbol_len(s, token.pos),
            _ => Err(self.mismatch(token, "an identifier or a string")),
        }
    }

    // -----------------------------------------------------------------------
    // Tags and leaves
    // -----------------------------------------------------------------------

    fn tag_from(&self, token: &Token, kind: TagKind) -> Result<Wtf8String, SyntaxError> {
        let what = match kind {
            TagKind::QuantUnit => "a unit",
            TagKind::Pickle | TagKind::Hash => "a tag",
        };
        let (tag, is_string) = match &token.kind {
            TokenKind::String(s) => (self.check_symbol_len(s, token.pos)?, true),
            TokenKind::Word { is_identifier } => {
                let text = token.text(self.src()).unwrap_or("");
                if *is_identifier {
                    (Wtf8String::from(text), false)
                } else {
                    (self.unquoted_tag_from(text, token.pos)?, false)
                }
            }
            TokenKind::Number(_) | TokenKind::HexRun | TokenKind::Base64Run | TokenKind::TagRun => {
                let text = token.text(self.src()).unwrap_or("");
                (self.unquoted_tag_from(text, token.pos)?, false)
            }
            _ => return Err(self.mismatch(token, what)),
        };

        if !self.strict_fval1 {
            // Flan broad tag rule (`LanguageValueParser._impl_checkTag`):
            // admit every string and every unquoted tag except a bare single
            // identifier as a pickle tag (`#widget`).
            if matches!(kind, TagKind::Pickle)
                && !is_string
                && !tag.as_str().is_some_and(is_unquoted_pickle_tag)
            {
                return Err(SyntaxError::identifier_pickle_tag(
                    token.text(self.src()).unwrap_or(""),
                    self.location_at(token.pos),
                ));
            }
            return Ok(tag);
        }

        // FVAL1 tag rule (`Fval1Parser._impl_checkTag`).
        let fits = tag.as_str().is_some_and(|s| match kind {
            TagKind::Pickle => is_type_tag(s),
            TagKind::Hash | TagKind::QuantUnit => is_tag(s),
        });
        if !is_string && fits {
            return Ok(tag);
        }

        let raw = token.text(self.src()).unwrap_or("");
        let loc = self.location_at(token.pos);
        match kind {
            TagKind::Pickle => Err(SyntaxError::fval1_pickle_tag_outside_syntax(raw, loc)),
            TagKind::Hash => Err(SyntaxError::fval1_hash_tag_outside_syntax(raw, loc)),
            TagKind::QuantUnit => Err(SyntaxError::fval1_quant_unit_outside_syntax(raw, loc)),
        }
    }

    fn unquoted_tag_from(&self, text: &str, pos: usize) -> Result<Wtf8String, SyntaxError> {
        match unquoted_flaw(text) {
            None => Ok(Wtf8String::from(text)),
            Some(TagFlaw::Name) => Err(SyntaxError::invalid_tag(text, self.location_at(pos))),
            Some(TagFlaw::Version) => Err(SyntaxError::invalid_tag_version(
                text,
                self.location_at(pos),
            )),
        }
    }

    fn check_symbol_len(&self, text: &Wtf8String, pos: usize) -> Result<Wtf8String, SyntaxError> {
        if text.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(SyntaxError::symbol_too_long(
                MAX_SYMBOL_LENGTH,
                self.location_at(pos),
            ));
        }
        Ok(text.clone())
    }

    fn leaf_from(&self, token: &Token) -> Result<Option<Value>, SyntaxError> {
        match &token.kind {
            TokenKind::String(s) => Ok(Some(Value::String(s.clone()))),
            TokenKind::Symbol(s) => Value::symbol(s.clone()).map(Some).map_err(|_| {
                SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.location_at(token.pos))
            }),
            TokenKind::Number(_) => self.value_from_number(token).map(Some),
            TokenKind::Word { .. } => Ok(match token.text(self.src()).unwrap_or("") {
                "true" => Some(Value::Boolean(true)),
                "false" => Some(Value::Boolean(false)),
                "null" => Some(Value::Null),
                "undefined" => Some(Value::Undefined),
                "infinity" => Some(Value::Float(f64::INFINITY)),
                "nan" => Some(Value::Float(f64::NAN)),
                _ => None,
            }),
            _ => Ok(None),
        }
    }

    fn value_from_number(&self, token: &Token) -> Result<Value, SyntaxError> {
        let text = token.text(self.src()).unwrap_or("");
        let num = match &token.kind {
            TokenKind::Number(NumberValue::Deferred) => {
                self.lexer.classify_number(text, token.pos)?
            }
            TokenKind::Number(n) => n.clone(),
            _ => unreachable!("value_from_number called on non-number"),
        };

        match num {
            NumberValue::Int(n) => Value::checked_int(n).map_err(|_| {
                SyntaxError::int_too_large(
                    flan_data_model::MAX_INT_BITS,
                    self.location_at(token.pos),
                )
            }),
            NumberValue::Invalid => Err(SyntaxError::invalid_number(
                text,
                self.location_at(token.pos),
            )),
            NumberValue::Float(x) => {
                if (x == 0.0 || !x.is_finite()) && is_float_out_of_range(x, text) {
                    return Err(SyntaxError::number_out_of_range(
                        text,
                        self.location_at(token.pos),
                    ));
                }
                Ok(Value::Float(x))
            }
            NumberValue::Deferred => unreachable!(),
        }
    }
}

fn is_float_out_of_range(x: f64, text: &str) -> bool {
    if x == 0.0 {
        // Nonzero digit before any exponent rounded to zero.
        for b in text.bytes() {
            if b == b'e' || b == b'E' {
                break;
            }
            if (b'1'..=b'9').contains(&b) {
                return true;
            }
        }
        false
    } else {
        // Literal with digits (not `infinity` or `nan`) rounded to infinity.
        text.bytes().any(|b| b.is_ascii_digit())
    }
}

fn insert_record_entry(
    entries: &mut BTreeMap<Wtf8String, Value>,
    first_duplicate: &mut Option<(Wtf8String, usize)>,
    key: Wtf8String,
    key_pos: usize,
    value: Value,
) {
    match entries.entry(key) {
        Entry::Occupied(occ) => {
            if first_duplicate.is_none() {
                *first_duplicate = Some((occ.key().clone(), key_pos));
            }
        }
        Entry::Vacant(vac) => {
            vac.insert(value);
        }
    }
}

#[cfg(test)]
mod tests {
    use flan_data_model::{FabricArray, MAX_ARRAY_LENGTH, Value};

    use super::{parse_series, parse_value, parse_value_bytes};
    use crate::output::SpanKind;
    use crate::syntax_error::MAX_DEPTH;
    use crate::writer::{Layout, spans_fval1, stringify_debug, stringify_fval1};

    #[test]
    fn round_trips_all_14_types() {
        let input = r#"{
  a_array: [
    1,
    hole,
    hole * 3,
    -0.0,
    infinity,
    -infinity,
    nan
  ],
  b_blob: #0x[deadbeef 0102],
  c_bool: [
    true,
    false
  ],
  d_hash: #base64[fid1: AAAA],
  e_msg: #.greet(
    "hi",
    1,
    loud: true
  ),
  f_null: null,
  g_pickle: #example.Thing@1 {
    nested: #Box@2(42)
  },
  h_quant: #quant[ms: 250],
  i_str: "hello\nworld",
  j_sym: @foo.bar@1,
  k_undef: undefined
}"#;

        let val = parse_value(input, Some("test.fval1")).unwrap();
        let compact = stringify_fval1(&val, Layout::Compact, false).unwrap();
        let val2 = parse_value(&compact, None).unwrap();
        assert!(val.data_equals(&val2).unwrap());

        let indented = stringify_fval1(&val, Layout::Indented, false).unwrap();
        let val3 = parse_value(&indented, None).unwrap();
        assert!(val.data_equals(&val3).unwrap());
    }

    #[test]
    fn parses_and_writes_multiline_strings_and_surrogates() {
        // Top-level multi-line string has no extra indentation.
        let top = Value::string("x\ny");
        assert_eq!(
            stringify_fval1(&top, Layout::Indented, false).unwrap(),
            "\"\"\"\nx\ny\n-\"\"\""
        );
        let parsed_top = parse_value(
            &stringify_fval1(&top, Layout::Indented, false).unwrap(),
            None,
        )
        .unwrap();
        assert!(top.data_equals(&parsed_top).unwrap());

        // Inside a container, multi-line string lines are indented one level.
        let nested = Value::Array(
            FabricArray::from_values(vec![Value::string("line 1\n\"\"\"quoted\"\"\"\n")]).unwrap(),
        );
        let written = stringify_fval1(&nested, Layout::Indented, false).unwrap();
        assert!(written.contains("\"\"\"\""));
        let parsed = parse_value(&written, None).unwrap();
        assert!(nested.data_equals(&parsed).unwrap());

        // Whitespace-only line shorter than closing indentation is accepted.
        let ws_short = "\"\"\"\n  a\n \n  b\n  -\"\"\"";
        assert!(
            parse_value(ws_short, None)
                .unwrap()
                .data_equals(&Value::string("a\n\nb"))
                .unwrap()
        );

        // Surrogate pair in `\u{...}` merges into a scalar value, while an
        // unpaired surrogate stays unpaired and escapes cleanly.
        let pair = parse_value(r#""\u{d83d, de00}""#, None).unwrap();
        assert!(pair.data_equals(&Value::string("😀")).unwrap());

        let lone = parse_value(r#""a\u{d800}b""#, None).unwrap();
        assert_eq!(
            stringify_fval1(&lone, Layout::Compact, false).unwrap(),
            r#""a\u{d800}b""#
        );
    }

    #[test]
    fn parses_fval1_prefix_comments_and_series() {
        let src = "// header\nfval1: 1 /* mid */ 2 fval1: [3, 4]\n";
        let values = parse_series(src, Some("series.fval1")).unwrap();
        assert_eq!(values.len(), 3);
        assert!(values[0].data_equals(&Value::int(1)).unwrap());
        assert!(values[1].data_equals(&Value::int(2)).unwrap());
        assert!(
            values[2]
                .data_equals(&Value::Array(
                    FabricArray::from_values(vec![Value::int(3), Value::int(4)]).unwrap()
                ))
                .unwrap()
        );

        assert!(parse_series("  // empty\n", None).unwrap().is_empty());
        let err = parse_value("  // empty\n", None).unwrap_err();
        assert_eq!(err.message, "Expected a value; found none.");
    }

    #[test]
    fn parses_and_writes_hex_and_binary_ints_and_numbers() {
        assert!(
            parse_value("0x_ff", None)
                .unwrap()
                .data_equals(&Value::int(255))
                .unwrap()
        );
        assert!(
            parse_value("0xFF_00", None)
                .unwrap()
                .data_equals(&Value::int(0xff00))
                .unwrap()
        );
        assert!(
            parse_value("-0b1010_0101", None)
                .unwrap()
                .data_equals(&Value::int(-0xa5))
                .unwrap()
        );
        assert!(
            parse_value("+1_000", None)
                .unwrap()
                .data_equals(&Value::int(1000))
                .unwrap()
        );
        assert!(
            parse_value("1.5e-2", None)
                .unwrap()
                .data_equals(&Value::Float(0.015))
                .unwrap()
        );
        // `infinity` and `nan` are valid message names and quant units.
        assert!(parse_value("#.infinity()", None).is_ok());
        assert!(parse_value("#quant[nan: 1]", None).is_ok());
    }

    #[test]
    fn iterative_nesting_depth_handles_512_and_rejects_513() {
        // Arrays 512 deep pass; 513 fail with `ends_run`.
        let ok_512 = format!("{}1{}", "[".repeat(MAX_DEPTH), "]".repeat(MAX_DEPTH));
        let val = parse_value(&ok_512, None).unwrap();
        assert_eq!(
            stringify_fval1(&val, Layout::Compact, false).unwrap(),
            ok_512
        );

        let too_deep = format!(
            "{}1{}",
            "[".repeat(MAX_DEPTH + 1),
            "]".repeat(MAX_DEPTH + 1)
        );
        let err = parse_value(&too_deep, None).unwrap_err();
        assert!(err.ends_run);
        assert_eq!(err.message, "Nesting too deep: more than 512 levels.");
        assert_eq!(err.location.column, Some(MAX_DEPTH + 1));

        // Parenthesized pickle payloads 512 deep pass iteratively without stack
        // overflow, and 513 deep fail.
        let pick_512 = format!("{}1{}", "#T@1(".repeat(MAX_DEPTH), ")".repeat(MAX_DEPTH));
        let pval = parse_value(&pick_512, None).unwrap();
        assert_eq!(
            stringify_fval1(&pval, Layout::Compact, false).unwrap(),
            pick_512
        );
        let pick_513 = format!(
            "{}1{}",
            "#T@1(".repeat(MAX_DEPTH + 1),
            ")".repeat(MAX_DEPTH + 1)
        );
        let perr = parse_value(&pick_513, None).unwrap_err();
        assert!(perr.ends_run);

        // Message arguments level opens at `(`: 511 arrays + `#.m()` -> `(` at
        // column 515.
        let msg_deep = format!(
            "{}#.m(){}",
            "[".repeat(MAX_DEPTH - 1),
            "]".repeat(MAX_DEPTH - 1)
        );
        let merr = parse_value(&msg_deep, None).unwrap_err();
        assert!(merr.ends_run);
        assert_eq!(merr.location.column, Some(515));

        // Writer also rejects 513-level values in FVAL1, while `debug` allows them.
        let deep_val = Value::Array(FabricArray::from_values(vec![val]).unwrap());
        let werr = stringify_fval1(&deep_val, Layout::Compact, false).unwrap_err();
        assert!(werr.ends_run());
        assert!(stringify_debug(&deep_val, Layout::Compact).is_ok());
    }

    #[test]
    fn enforces_sparse_hole_runs_and_array_and_int_limits() {
        let max_arr = parse_value("[hole * 4294967295]", None).unwrap();
        let Value::Array(ref arr) = max_arr else {
            panic!("expected array");
        };
        assert_eq!(arr.len(), MAX_ARRAY_LENGTH);
        assert_eq!(arr.size(), 0);
        assert_eq!(
            stringify_fval1(&max_arr, Layout::Compact, false).unwrap(),
            "[hole*4294967295]"
        );

        let too_long = parse_value("[hole * 4294967296]", None).unwrap_err();
        assert!(too_long.ends_run);
        assert_eq!(
            too_long.message,
            "Array too long: more than 4294967295 elements."
        );

        let ok_int = format!("0x{}", "f".repeat(131_072));
        assert!(parse_value(&ok_int, None).is_ok());
        let big_int = format!("0x1{}", "0".repeat(131_072));
        let big_err = parse_value(&big_int, None).unwrap_err();
        assert!(big_err.ends_run);
        assert_eq!(big_err.message, "`int` too large: more than 524288 bits.");
    }

    #[test]
    fn rejects_malformed_fval1_and_invalid_utf8_with_exact_messages() {
        let e = parse_value("[1]]", None).unwrap_err();
        assert_eq!(e.message, "Unmatched `]`.");
        assert_eq!(e.location.column, Some(4));

        let e = parse_value("1x", None).unwrap_err();
        assert_eq!(e.message, "Invalid number: `1x`.");
        assert_eq!(e.location.column, Some(1));

        let e = parse_value("#T(1)", None).unwrap_err();
        assert_eq!(
            e.message,
            "Cannot use the pickle tag `T` in FVAL1: it is not a valid type tag."
        );
        assert_eq!(e.location.column, Some(2));

        let e = parse_value("[1,]", None).unwrap_err();
        assert_eq!(e.message, "Trailing comma not allowed.");
        assert_eq!(e.location.column, Some(3));

        let e = parse_value_bytes(&[0xff], Some("bad")).unwrap_err();
        assert_eq!(e.message, "Invalid UTF-8 byte sequence at byte 0.");
        assert_eq!(e.location.line, Some(1));
        assert_eq!(e.location.column, Some(1));

        assert!(parse_value("#base64[a b: AA]", None).is_err());
        assert!(parse_value("#. m()", None).is_err());
        assert!(parse_value("1e_-5", None).is_err());
        assert!(parse_series("1true", None).is_err());
        assert!(parse_series("1fval1:2", None).is_err());
        assert_eq!(parse_series("@a@1@b", None).unwrap().len(), 2);

        // Non-graphic characters in unexpected-character and invalid-escape errors.
        let unassigned = parse_value("\u{0378}", None).unwrap_err();
        assert_eq!(unassigned.message, "Unexpected character: `\\u{378}`.");
        let tab_esc = parse_value("\"\\\t\"", None).unwrap_err();
        assert_eq!(tab_esc.message, "Invalid escape: `\\\\u{9}`.");
    }

    #[test]
    fn emits_styled_spans_for_fval1_values() {
        let val = parse_value("{a: [1, hole * 2, \"hi\"]}", None).unwrap();
        let spans = spans_fval1(&val, Layout::Compact, true).unwrap();
        assert_eq!(spans[0].kind, SpanKind::Prefix);
        assert_eq!(spans[0].text, "fval1:");
        assert!(
            spans
                .iter()
                .any(|s| s.kind == SpanKind::Key && s.text == "a")
        );
        assert!(
            spans
                .iter()
                .any(|s| s.kind == SpanKind::Keyword && s.text == "hole")
        );
        assert!(
            spans
                .iter()
                .any(|s| s.kind == SpanKind::String && s.text == "\"hi\"")
        );
        let joined: String = spans.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(joined, "fval1:{a:[1,hole*2,\"hi\"]}");
    }

    #[test]
    fn debug_writes_non_fval1_tags() {
        let p = Value::pickle("widget", Value::int(1)).unwrap();
        assert!(stringify_fval1(&p, Layout::Compact, false).is_err());
        assert_eq!(
            stringify_debug(&p, Layout::Compact).unwrap(),
            "#\"widget\"(1)"
        );

        let p2 = Value::pickle("com.example.Draft", Value::int(1)).unwrap();
        assert!(stringify_fval1(&p2, Layout::Compact, false).is_err());
        assert_eq!(
            stringify_debug(&p2, Layout::Compact).unwrap(),
            "#com.example.Draft(1)"
        );
    }

    #[test]
    fn enforces_tag_place_rules_matching_syntax_tag_place_cases() {
        let cases: &[(&str, usize, &str)] = &[
            (
                "#a.b(1)",
                2,
                "Cannot use the pickle tag `a.b` in FVAL1: it is not a valid type tag.",
            ),
            ("{ a.b: 1 }", 3, "Invalid record key: `a.b`."),
            ("{ a: 1, b.c: 2 }", 9, "Invalid record key: `b.c`."),
            (
                "#quant[a.b: 1]",
                8,
                "Cannot use the quant unit `a.b` in FVAL1: it is not a valid tag.",
            ),
            ("#base64 a.b", 9, "Unexpected token `a`; expected `[`."),
            ("#base64 a.b@1", 9, "Unexpected token `a`; expected `[`."),
            ("#0x a.b", 5, "Unexpected token `a`; expected `[`."),
            ("#0x Aa.b: [", 5, "Unexpected token `Aa`; expected `[`."),
            ("#quant a.b", 8, "Unexpected token `a`; expected `[`."),
            (
                "#T@1 a.b",
                6,
                "Unexpected token `a`; expected `(`, `[`, or `{`.",
            ),
            (
                "#T@1 a.b@1",
                6,
                "Unexpected token `a`; expected `(`, `[`, or `{`.",
            ),
            ("#.a.b()", 4, "Unexpected token `.`; expected `(`."),
        ];
        for &(src, col, expected_msg) in cases {
            let err = parse_value(src, Some("stdin")).unwrap_err();
            assert_eq!(err.location.column, Some(col), "wrong column for `{src}`");
            assert_eq!(err.message, expected_msg, "wrong message for `{src}`");
        }

        // Duplicate record key still yields to a later syntax error in the same record.
        let dup_then_syn = parse_value("{ a: 1, a: 2, ] }", None).unwrap_err();
        assert_ne!(dup_then_syn.message, "Duplicate key: `a`.");
        let dup_only = parse_value("{ a: 1, a: 2 }", None).unwrap_err();
        assert_eq!(dup_only.message, "Duplicate key: `a`.");
        assert_eq!(dup_only.location.column, Some(9));
    }
}
