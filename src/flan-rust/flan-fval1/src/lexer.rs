//! Hand-written FVAL1 lexer supporting comments, single-line and multi-line
//! strings, `\u{...}` escapes, `_`-spaced integers and floats, symbols,
//! `#`-prefixed forms, and `fval1:` prefixes.

use flan_util::{LineTally, Wtf8Buf, Wtf8String, is_identifier, is_unquoted_tag};
use num_bigint::BigInt;

use crate::syntax_error::{SyntaxError, SyntaxLocation};

/// A lexed FVAL1 token with its 1-based start line and column.
#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    /// The token's kind and payload.
    pub kind: TokenKind,
    /// 1-based line where the token starts.
    pub line: usize,
    /// 1-based column (in Unicode code points) where the token starts.
    pub column: usize,
}

/// FVAL1 token kinds.
#[derive(Clone, Debug, PartialEq)]
pub enum TokenKind {
    /// `[`
    LBracket,
    /// `]`
    RBracket,
    /// `{`
    LBrace,
    /// `}`
    RBrace,
    /// `(`
    LParen,
    /// `)`
    RParen,
    /// `,`
    Comma,
    /// `:`
    Colon,
    /// `*`
    Star,
    /// `#`
    Hash,
    /// `#.`
    HashDot,
    /// `@`
    At,
    /// Format prefix `fval1:` (single token with no space before `:`).
    FormatPrefix(String),
    /// A decoded string literal (single-line or multi-line).
    String(Wtf8String),
    /// A decoded integer literal.
    Int(BigInt),
    /// A decoded float literal.
    Float(f64),
    /// An unquoted word (identifier, keyword, tag, or minimal whole number
    /// when scanned as a record key). Also stores raw text for numbers when
    /// needed as unquoted record keys.
    Word(String),
    /// End of input.
    Eof,
}

/// Lexes FVAL1 text into tokens on demand, tracking 1-based line and column
/// positions.
pub struct Lexer<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
    tally: LineTally,
    path: Option<String>,
}

impl<'a> Lexer<'a> {
    /// Creates a new lexer over `src`, with an optional source `path` for
    /// error messages.
    pub fn new(src: &'a str, path: Option<String>) -> Self {
        Self {
            src,
            bytes: src.as_bytes(),
            pos: 0,
            tally: LineTally::new(),
            path,
        }
    }

    /// Returns the current 1-based `(line, column)`.
    pub fn position(&self) -> (usize, usize) {
        (self.tally.line(), self.tally.column())
    }

    /// Creates a [`SyntaxLocation`] at `(line, column)` with this lexer's path.
    pub fn loc(&self, line: usize, column: usize) -> SyntaxLocation {
        SyntaxLocation {
            path: self.path.clone(),
            line: Some(line),
            column: Some(column),
        }
    }

    /// Creates a [`SyntaxError`] at `(line, column)`.
    pub fn error(&self, line: usize, column: usize, message: impl Into<String>) -> SyntaxError {
        SyntaxError::new(message, self.loc(line, column))
    }

    /// Skips whitespace and comments (`//` and `/* */`).
    pub fn skip_ws_and_comments(&mut self) -> Result<(), SyntaxError> {
        loop {
            while let Some(&b) = self.bytes.get(self.pos) {
                match b {
                    b' ' | b'\t' | b'\n' | b'\r' => {
                        self.advance_ascii();
                    }
                    _ => break,
                }
            }

            if self.bytes.get(self.pos) == Some(&b'/') {
                match self.bytes.get(self.pos + 1) {
                    Some(&b'/') => {
                        self.advance_ascii();
                        self.advance_ascii();
                        while let Some(ch) = self.peek_char() {
                            if ch == '\n' || ch == '\r' {
                                break;
                            }
                            self.advance_char();
                        }
                        continue;
                    }
                    Some(&b'*') => {
                        let (line, col) = self.position();
                        self.advance_ascii();
                        self.advance_ascii();
                        let mut closed = false;
                        while self.pos < self.bytes.len() {
                            if self.bytes[self.pos] == b'*'
                                && self.bytes.get(self.pos + 1) == Some(&b'/')
                            {
                                self.advance_ascii();
                                self.advance_ascii();
                                closed = true;
                                break;
                            }
                            self.advance_char();
                        }
                        if !closed {
                            return Err(self.error(line, col, "Unterminated block comment."));
                        }
                        continue;
                    }
                    _ => break,
                }
            }

            break;
        }
        Ok(())
    }

    /// Reads the next token.
    pub fn next_token(&mut self) -> Result<Token, SyntaxError> {
        self.skip_ws_and_comments()?;
        let (line, column) = self.position();

        let Some(&b) = self.bytes.get(self.pos) else {
            return Ok(Token {
                kind: TokenKind::Eof,
                line,
                column,
            });
        };

        let kind = match b {
            b'[' => {
                self.advance_ascii();
                TokenKind::LBracket
            }
            b']' => {
                self.advance_ascii();
                TokenKind::RBracket
            }
            b'{' => {
                self.advance_ascii();
                TokenKind::LBrace
            }
            b'}' => {
                self.advance_ascii();
                TokenKind::RBrace
            }
            b'(' => {
                self.advance_ascii();
                TokenKind::LParen
            }
            b')' => {
                self.advance_ascii();
                TokenKind::RParen
            }
            b',' => {
                self.advance_ascii();
                TokenKind::Comma
            }
            b':' => {
                self.advance_ascii();
                TokenKind::Colon
            }
            b'*' => {
                self.advance_ascii();
                TokenKind::Star
            }
            b'@' => {
                self.advance_ascii();
                TokenKind::At
            }
            b'#' => {
                self.advance_ascii();
                if self.bytes.get(self.pos) == Some(&b'.') {
                    self.advance_ascii();
                    TokenKind::HashDot
                } else {
                    TokenKind::Hash
                }
            }
            b'"' => TokenKind::String(self.read_string(line, column)?),
            b'+' | b'-' => self.read_signed_number(line, column)?,
            b'0'..=b'9' => self.read_number(line, column, None)?,
            _ if b.is_ascii_alphabetic() || b == b'_' => self.read_word_or_prefix(line, column)?,
            _ => {
                let ch = self.peek_char().expect("non-empty slice");
                return Err(self.error(line, column, format!("Unexpected character: `{ch}`.")));
            }
        };

        Ok(Token { kind, line, column })
    }

    /// Reads the raw digit body inside `#0x[...]` or `#base64[...]` (up to the
    /// matching `]`), skipping whitespace and comments and validating that
    /// digits are closed by `]`.
    pub fn read_bracketed_digits(
        &mut self,
        open_line: usize,
        open_col: usize,
    ) -> Result<String, SyntaxError> {
        let mut digits = String::new();
        loop {
            self.skip_ws_and_comments()?;
            match self.bytes.get(self.pos) {
                None => {
                    return Err(self.error(open_line, open_col, "Unterminated `[` block."));
                }
                Some(&b']') => {
                    self.advance_ascii();
                    return Ok(digits);
                }
                Some(_) => {
                    let ch = self.advance_char().expect("non-empty");
                    digits.push(ch);
                }
            }
        }
    }

    /// Peeks whether the next non-whitespace/comment character is `target`,
    /// without consuming it.
    pub fn peek_is_byte(&mut self, target: u8) -> Result<bool, SyntaxError> {
        self.skip_ws_and_comments()?;
        Ok(self.bytes.get(self.pos) == Some(&target))
    }

    /// Reads an unquoted symbol name directly after `@` (no whitespace allowed
    /// between `@` and the name).
    pub fn read_symbol_after_at(
        &mut self,
        at_line: usize,
        at_col: usize,
    ) -> Result<Wtf8String, SyntaxError> {
        let Some(&b) = self.bytes.get(self.pos) else {
            return Err(self.error(at_line, at_col, "Expected a symbol name after `@`."));
        };
        if b == b'"' {
            let (line, col) = self.position();
            return self.read_string(line, col);
        }
        if !(b.is_ascii_alphabetic() || b == b'_') {
            return Err(self.error(at_line, at_col, "Expected a symbol name after `@`."));
        }
        let (line, col) = self.position();
        let word = self.scan_tag_word();
        if !is_unquoted_tag(&word) {
            return Err(self.error(line, col, format!("Invalid symbol: `@{word}`.")));
        }
        Ok(Wtf8String::from(word))
    }

    /// Reads a tag or quoted string immediately after `#` (no whitespace
    /// allowed between `#` and the tag).
    pub fn read_hash_head(
        &mut self,
        hash_line: usize,
        hash_col: usize,
    ) -> Result<String, SyntaxError> {
        let Some(&b) = self.bytes.get(self.pos) else {
            return Err(self.error(hash_line, hash_col, "Expected a tag after `#`."));
        };
        if b == b'0' && self.bytes.get(self.pos + 1) == Some(&b'x') {
            self.advance_ascii();
            self.advance_ascii();
            return Ok("0x".to_string());
        }
        if !(b.is_ascii_alphabetic() || b == b'_') {
            return Err(self.error(hash_line, hash_col, "Expected a tag after `#`."));
        }
        Ok(self.scan_tag_word())
    }

    /// Reads a record key token or `}` for the parser.
    ///
    /// A bare non-negative integer token like `0` or `10` (with no sign, no
    /// `_`, no fraction, no exponent) is also valid as an unquoted record key.
    pub fn next_record_key_or_end(&mut self) -> Result<RecordKeyToken, SyntaxError> {
        self.skip_ws_and_comments()?;
        let (line, column) = self.position();

        let Some(&b) = self.bytes.get(self.pos) else {
            return Ok(RecordKeyToken::Eof { line, column });
        };

        match b {
            b'}' => {
                self.advance_ascii();
                Ok(RecordKeyToken::RBrace { line, column })
            }
            b'"' => {
                let s = self.read_string(line, column)?;
                Ok(RecordKeyToken::Quoted {
                    key: s,
                    line,
                    column,
                })
            }
            b'0'..=b'9' => {
                let start = self.pos;
                while let Some(&c) = self.bytes.get(self.pos) {
                    if c.is_ascii_alphanumeric() || c == b'_' {
                        self.advance_ascii();
                    } else {
                        break;
                    }
                }
                let text = self.src[start..self.pos].to_string();
                Ok(RecordKeyToken::Unquoted { text, line, column })
            }
            _ if b.is_ascii_alphabetic() || b == b'_' => {
                let text = self.scan_tag_word();
                Ok(RecordKeyToken::Unquoted { text, line, column })
            }
            _ => {
                let ch = self.peek_char().expect("non-empty");
                Err(self.error(line, column, format!("Unexpected character: `{ch}`.")))
            }
        }
    }

    /// Scans a tag-like word: identifier chars, `.`, and `@` followed by
    /// digits/identifier chars (stopping at delimiter/whitespace/punctuation).
    fn scan_tag_word(&mut self) -> String {
        let start = self.pos;
        while let Some(&c) = self.bytes.get(self.pos) {
            if c.is_ascii_alphanumeric() || c == b'_' || c == b'.' || c == b'@' {
                self.advance_ascii();
            } else {
                break;
            }
        }
        self.src[start..self.pos].to_string()
    }

    /// Reads an identifier/word, recognizing `infinity`, `nan`, and `<ident>:`
    /// format prefixes.
    fn read_word_or_prefix(&mut self, line: usize, col: usize) -> Result<TokenKind, SyntaxError> {
        let word = self.scan_tag_word();

        // Check for a format prefix `<ident>:` directly adjacent to `:`.
        // Note: inside records, `next_record_key_or_end` is used instead, so a
        // bare word followed immediately by `:` in value position is always a
        // format prefix candidate (`fval1:`, or an invalid prefix like `fval2:`).
        if self.bytes.get(self.pos) == Some(&b':') && is_identifier(&word) {
            self.advance_ascii();
            return Ok(TokenKind::FormatPrefix(word));
        }

        match word.as_str() {
            "infinity" => Ok(TokenKind::Float(f64::INFINITY)),
            "nan" => Ok(TokenKind::Float(f64::NAN)),
            _ => {
                let _ = (line, col);
                Ok(TokenKind::Word(word))
            }
        }
    }

    /// Reads a signed number (`+...` or `-...`), including `+infinity` and
    /// `-infinity`.
    fn read_signed_number(&mut self, line: usize, col: usize) -> Result<TokenKind, SyntaxError> {
        let sign = self.bytes[self.pos];
        self.advance_ascii();

        // Check for `+infinity` or `-infinity`.
        if self.src[self.pos..].starts_with("infinity")
            && !self
                .bytes
                .get(self.pos + "infinity".len())
                .is_some_and(|&b| b.is_ascii_alphanumeric() || b == b'_')
        {
            for _ in 0.."infinity".len() {
                self.advance_ascii();
            }
            return Ok(TokenKind::Float(if sign == b'-' {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            }));
        }

        if !self.bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
            return Err(self.error(
                line,
                col,
                format!("Invalid number: unexpected `{}`.", sign as char),
            ));
        }

        self.read_number(line, col, Some(sign))
    }

    /// Reads an integer or float token. `sign` is `Some(b'+')`, `Some(b'-')`,
    /// or `None`.
    fn read_number(
        &mut self,
        line: usize,
        col: usize,
        sign: Option<u8>,
    ) -> Result<TokenKind, SyntaxError> {
        let neg = sign == Some(b'-');

        // Hex (`0x`) or binary (`0b`) integer literals.
        if self.bytes.get(self.pos) == Some(&b'0')
            && matches!(
                self.bytes.get(self.pos + 1),
                Some(b'x' | b'X' | b'b' | b'B')
            )
        {
            let prefix_char = self.bytes[self.pos + 1];
            let radix = if matches!(prefix_char, b'x' | b'X') {
                16
            } else {
                2
            };
            self.advance_ascii();
            self.advance_ascii();

            let body_start = self.pos;
            while let Some(&c) = self.bytes.get(self.pos) {
                if c.is_ascii_alphanumeric() || c == b'_' {
                    self.advance_ascii();
                } else {
                    break;
                }
            }
            let body = &self.src[body_start..self.pos];
            if body.is_empty() || body.starts_with('_') || body.ends_with('_') {
                return Err(self.error(line, col, "Invalid integer literal."));
            }

            let mut cleaned = String::with_capacity(body.len());
            for ch in body.chars() {
                if ch == '_' {
                    continue;
                }
                let ok = if radix == 16 {
                    ch.is_ascii_hexdigit()
                } else {
                    ch == '0' || ch == '1'
                };
                if !ok {
                    return Err(self.error(line, col, "Invalid integer literal."));
                }
                cleaned.push(ch);
            }

            let mag = BigInt::parse_bytes(cleaned.as_bytes(), radix)
                .ok_or_else(|| self.error(line, col, "Invalid integer literal."))?;
            let val = if neg { -mag } else { mag };
            return Ok(TokenKind::Int(val));
        }

        // Decimal integer or float.
        let int_start = self.pos;
        while let Some(&c) = self.bytes.get(self.pos) {
            if c.is_ascii_digit() || c == b'_' {
                self.advance_ascii();
            } else {
                break;
            }
        }
        let int_part = &self.src[int_start..self.pos];

        // A `.` is part of a float only when directly followed by a digit.
        let mut is_float = false;
        let mut frac_part = "";
        if self.bytes.get(self.pos) == Some(&b'.')
            && self.bytes.get(self.pos + 1).is_some_and(u8::is_ascii_digit)
        {
            if int_part.ends_with('_') {
                return Err(self.error(line, col, "Invalid number: `_` cannot precede `.`."));
            }
            is_float = true;
            self.advance_ascii(); // consume '.'
            let frac_start = self.pos;
            while let Some(&c) = self.bytes.get(self.pos) {
                if c.is_ascii_digit() || c == b'_' {
                    self.advance_ascii();
                } else {
                    break;
                }
            }
            frac_part = &self.src[frac_start..self.pos];
        }

        // Optional exponent (`e` / `E`).
        let mut exp_sign: Option<u8> = None;
        let mut exp_part = "";
        if matches!(self.bytes.get(self.pos), Some(b'e' | b'E')) {
            is_float = true;
            self.advance_ascii();
            // Allow `_` between `e` and sign or digits (per float.md: `_`
            // allowed between any two characters except start/end/next to `.`).
            while self.bytes.get(self.pos) == Some(&b'_') {
                self.advance_ascii();
            }
            if matches!(self.bytes.get(self.pos), Some(b'+' | b'-')) {
                exp_sign = Some(self.bytes[self.pos]);
                self.advance_ascii();
                while self.bytes.get(self.pos) == Some(&b'_') {
                    self.advance_ascii();
                }
            }
            let exp_start = self.pos;
            while let Some(&c) = self.bytes.get(self.pos) {
                if c.is_ascii_digit() || c == b'_' {
                    self.advance_ascii();
                } else {
                    break;
                }
            }
            exp_part = &self.src[exp_start..self.pos];
            if exp_part.is_empty() || exp_part.ends_with('_') {
                return Err(self.error(line, col, "Invalid float exponent."));
            }
        }

        // Check trailing `_` on the token as a whole.
        if !is_float && int_part.ends_with('_') {
            return Err(self.error(line, col, "Invalid number: trailing `_`."));
        }
        if is_float && exp_part.is_empty() && frac_part.ends_with('_') {
            return Err(self.error(line, col, "Invalid number: trailing `_`."));
        }

        let clean_int: String = int_part.chars().filter(|&c| c != '_').collect();
        if clean_int.is_empty() {
            return Err(self.error(line, col, "Invalid number."));
        }
        if clean_int.len() > 1 && clean_int.starts_with('0') {
            return Err(self.error(line, col, "Leading zeros are not allowed."));
        }

        if !is_float {
            let mag = BigInt::parse_bytes(clean_int.as_bytes(), 10)
                .ok_or_else(|| self.error(line, col, "Invalid integer literal."))?;
            let val = if neg { -mag } else { mag };
            return Ok(TokenKind::Int(val));
        }

        let clean_frac: String = frac_part.chars().filter(|&c| c != '_').collect();
        let clean_exp: String = exp_part.chars().filter(|&c| c != '_').collect();

        let mut repr =
            String::with_capacity(clean_int.len() + clean_frac.len() + clean_exp.len() + 4);
        if neg {
            repr.push('-');
        }
        repr.push_str(&clean_int);
        if !clean_frac.is_empty() {
            repr.push('.');
            repr.push_str(&clean_frac);
        }
        if !clean_exp.is_empty() {
            repr.push('e');
            if let Some(s) = exp_sign {
                repr.push(s as char);
            }
            repr.push_str(&clean_exp);
        }

        let parsed: f64 = repr
            .parse()
            .map_err(|_| self.error(line, col, "Invalid float literal."))?;

        let has_nonzero_digit =
            clean_int.bytes().any(|b| b != b'0') || clean_frac.bytes().any(|b| b != b'0');
        if parsed.is_infinite() || (has_nonzero_digit && parsed == 0.0) {
            return Err(self.error(line, col, "Number out of range."));
        }

        Ok(TokenKind::Float(parsed))
    }

    /// Reads a single-line or multi-line FVAL1 string literal.
    fn read_string(
        &mut self,
        start_line: usize,
        start_col: usize,
    ) -> Result<Wtf8String, SyntaxError> {
        let mut quote_count = 0usize;
        while self.bytes.get(self.pos + quote_count) == Some(&b'"') {
            quote_count += 1;
        }

        if quote_count >= 3 {
            for _ in 0..quote_count {
                self.advance_ascii();
            }
            return self.read_multiline_string(start_line, start_col, quote_count);
        }

        // Single-line string (handles `""` as empty string too).
        self.advance_ascii(); // opening `"`
        let mut out = Wtf8Buf::new();

        loop {
            let (ch_line, ch_col) = self.position();
            let Some(ch) = self.peek_char() else {
                return Err(self.error(start_line, start_col, "Unterminated string."));
            };

            match ch {
                '"' => {
                    self.advance_ascii();
                    return Ok(out.into_string());
                }
                '\n' | '\r' => {
                    return Err(self.error(ch_line, ch_col, "Unterminated string."));
                }
                '\\' => {
                    self.advance_ascii();
                    self.read_escape(&mut out, ch_line, ch_col)?;
                }
                c if is_forbidden_raw_control(c) => {
                    return Err(self.error(
                        ch_line,
                        ch_col,
                        format!("Unescaped control character in string: U+{:04X}.", c as u32),
                    ));
                }
                c => {
                    self.advance_char();
                    out.push_char(c);
                }
            }
        }
    }

    /// Reads a multi-line string whose opening run of `quote_count` (`>= 3`)
    /// quotes has just been consumed.
    fn read_multiline_string(
        &mut self,
        start_line: usize,
        start_col: usize,
        quote_count: usize,
    ) -> Result<Wtf8String, SyntaxError> {
        // Opening quotes must be immediately followed by a line break.
        let (lb_line, lb_col) = self.position();
        if !self.consume_line_break() {
            return Err(self.error(
                lb_line,
                lb_col,
                "Expected a line break after opening multi-line string quotes.",
            ));
        }

        struct RawLine {
            indent: String,
            content: Wtf8String,
            suppress_newline: bool,
            is_blank: bool,
            line_no: usize,
            col_no: usize,
        }

        let mut lines: Vec<RawLine> = Vec::new();

        loop {
            let (line_no, col_no) = self.position();
            if self.pos >= self.bytes.len() {
                return Err(self.error(start_line, start_col, "Unterminated multi-line string."));
            }

            // Scan leading indentation (spaces and tabs).
            let indent_start = self.pos;
            while matches!(self.bytes.get(self.pos), Some(b' ' | b'\t')) {
                self.advance_ascii();
            }
            let indent = self.src[indent_start..self.pos].to_string();

            // Check for closing delimiter (`"`*quote_count or `-` + `"`*quote_count).
            let (has_dash, delim_start) = if self.bytes.get(self.pos) == Some(&b'-')
                && self.count_quotes_at(self.pos + 1) == quote_count
            {
                (true, self.pos + 1)
            } else if self.count_quotes_at(self.pos) == quote_count {
                (false, self.pos)
            } else {
                (false, usize::MAX)
            };

            if delim_start != usize::MAX {
                let (dash_line, dash_col) = self.position();
                if has_dash {
                    if lines.is_empty() {
                        return Err(self.error(
                            dash_line,
                            dash_col,
                            "Cannot use `-` to end a multi-line string with no lines.",
                        ));
                    }
                    self.advance_ascii(); // `-`
                }
                for _ in 0..quote_count {
                    self.advance_ascii();
                }

                // Validate indentation of all non-blank content lines against
                // the closing delimiter's indentation.
                let mut out = Wtf8Buf::new();
                let line_count = lines.len();
                for (idx, raw) in lines.into_iter().enumerate() {
                    if !raw.is_blank {
                        if !raw.indent.starts_with(&indent) {
                            return Err(self.error(
                                raw.line_no,
                                raw.col_no,
                                "A line of a multi-line string must match the indentation of its closing quotes.",
                            ));
                        }
                        let extra_indent = &raw.indent[indent.len()..];
                        out.push_str(extra_indent);
                        out.push_wtf8(&raw.content);
                    }
                    let is_last = idx + 1 == line_count;
                    if !raw.suppress_newline && !(is_last && has_dash) {
                        out.push_char('\n');
                    }
                }
                return Ok(out.into_string());
            }

            // Empty line (blank line with no content before line break).
            if self.consume_line_break() {
                // Only truly blank (empty) lines skip indentation check; lines
                // containing spaces/tabs must still match closing indentation.
                lines.push(RawLine {
                    is_blank: indent.is_empty(),
                    indent,
                    content: Wtf8String::empty(),
                    suppress_newline: false,
                    line_no,
                    col_no,
                });
                continue;
            }

            // Content line: read characters up to line break.
            let mut content = Wtf8Buf::new();
            let mut suppress_newline = false;
            loop {
                let (ch_line, ch_col) = self.position();
                let Some(ch) = self.peek_char() else {
                    return Err(self.error(
                        start_line,
                        start_col,
                        "Unterminated multi-line string.",
                    ));
                };

                if ch == '\n' || ch == '\r' {
                    self.consume_line_break();
                    break;
                }

                if ch == '\\' {
                    self.advance_ascii();
                    // A `\` directly before a line break suppresses that break.
                    if self.consume_line_break() {
                        suppress_newline = true;
                        break;
                    }
                    self.read_escape(&mut content, ch_line, ch_col)?;
                    continue;
                }

                if is_forbidden_raw_control(ch) {
                    return Err(self.error(
                        ch_line,
                        ch_col,
                        format!(
                            "Unescaped control character in string: U+{:04X}.",
                            ch as u32
                        ),
                    ));
                }

                self.advance_char();
                content.push_char(ch);
            }

            lines.push(RawLine {
                indent,
                content: content.into_string(),
                suppress_newline,
                is_blank: false,
                line_no,
                col_no,
            });
        }
    }

    /// Reads an escape sequence after `\` has been consumed.
    fn read_escape(
        &mut self,
        out: &mut Wtf8Buf,
        esc_line: usize,
        esc_col: usize,
    ) -> Result<(), SyntaxError> {
        let Some(ch) = self.peek_char() else {
            return Err(self.error(esc_line, esc_col, "Unterminated escape sequence."));
        };
        match ch {
            '\\' => {
                self.advance_ascii();
                out.push_char('\\');
            }
            '"' => {
                self.advance_ascii();
                out.push_char('"');
            }
            'n' => {
                self.advance_ascii();
                out.push_char('\n');
            }
            'r' => {
                self.advance_ascii();
                out.push_char('\r');
            }
            't' => {
                self.advance_ascii();
                out.push_char('\t');
            }
            'e' => {
                self.advance_ascii();
                out.push_char('\x1b');
            }
            'u' => {
                self.advance_ascii();
                if self.bytes.get(self.pos) != Some(&b'{') {
                    return Err(self.error(esc_line, esc_col, "Expected `{` after `\\u`."));
                }
                self.advance_ascii();

                let mut first = true;
                loop {
                    if !first {
                        while self.bytes.get(self.pos) == Some(&b' ') {
                            self.advance_ascii();
                        }
                    }
                    let hex_start = self.pos;
                    while let Some(&b) = self.bytes.get(self.pos) {
                        if b.is_ascii_hexdigit() {
                            self.advance_ascii();
                        } else {
                            break;
                        }
                    }
                    let hex = &self.src[hex_start..self.pos];
                    if hex.is_empty() {
                        return Err(self.error(esc_line, esc_col, "Invalid `\\u{...}` escape."));
                    }
                    let cp = u32::from_str_radix(hex, 16)
                        .map_err(|_| self.error(esc_line, esc_col, "Code point out of range."))?;
                    out.push_code_point(cp)
                        .map_err(|_| self.error(esc_line, esc_col, "Code point out of range."))?;
                    first = false;

                    match self.bytes.get(self.pos) {
                        Some(&b'}') => {
                            self.advance_ascii();
                            break;
                        }
                        Some(&b',') => {
                            self.advance_ascii();
                        }
                        Some(&b' ') => {
                            while self.bytes.get(self.pos) == Some(&b' ') {
                                self.advance_ascii();
                            }
                            if self.bytes.get(self.pos) != Some(&b',') {
                                return Err(self.error(
                                    esc_line,
                                    esc_col,
                                    "Invalid `\\u{...}` escape.",
                                ));
                            }
                            self.advance_ascii();
                        }
                        _ => {
                            return Err(self.error(
                                esc_line,
                                esc_col,
                                "Invalid `\\u{...}` escape.",
                            ));
                        }
                    }
                }
            }
            other => {
                return Err(self.error(
                    esc_line,
                    esc_col,
                    format!("Unknown escape sequence: `\\{other}`."),
                ));
            }
        }
        Ok(())
    }

    fn count_quotes_at(&self, mut pos: usize) -> usize {
        let mut count = 0;
        while self.bytes.get(pos) == Some(&b'"') {
            count += 1;
            pos += 1;
        }
        count
    }

    fn consume_line_break(&mut self) -> bool {
        match self.bytes.get(self.pos) {
            Some(&b'\n') => {
                self.advance_ascii();
                true
            }
            Some(&b'\r') => {
                self.advance_ascii();
                if self.bytes.get(self.pos) == Some(&b'\n') {
                    self.advance_ascii();
                }
                true
            }
            _ => false,
        }
    }

    #[inline]
    fn peek_char(&self) -> Option<char> {
        self.src[self.pos..].chars().next()
    }

    #[inline]
    fn advance_ascii(&mut self) {
        let ch = self.bytes[self.pos] as char;
        self.pos += 1;
        self.tally.add_char(ch);
    }

    #[inline]
    fn advance_char(&mut self) -> Option<char> {
        let ch = self.src[self.pos..].chars().next()?;
        self.pos += ch.len_utf8();
        self.tally.add_char(ch);
        Some(ch)
    }
}

/// Token returned when expecting a record key or `}`.
#[derive(Clone, Debug, PartialEq)]
pub enum RecordKeyToken {
    /// `}`
    RBrace {
        /// 1-based line.
        line: usize,
        /// 1-based column.
        column: usize,
    },
    /// A quoted string key.
    Quoted {
        /// Key content.
        key: Wtf8String,
        /// 1-based line.
        line: usize,
        /// 1-based column.
        column: usize,
    },
    /// An unquoted word or whole-number key.
    Unquoted {
        /// Raw token text.
        text: String,
        /// 1-based line.
        line: usize,
        /// 1-based column.
        column: usize,
    },
    /// End of input.
    Eof {
        /// 1-based line.
        line: usize,
        /// 1-based column.
        column: usize,
    },
}

#[inline]
const fn is_forbidden_raw_control(c: char) -> bool {
    let cp = c as u32;
    (cp < 0x20 && cp != 0x09) || cp == 0x7f
}
