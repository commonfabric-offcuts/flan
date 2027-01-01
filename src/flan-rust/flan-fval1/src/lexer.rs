//! Lexer and specialized tokenizers for FVAL1, ported from the JS implementation
//! (`WhitespaceTokenizer`, `StringTokenizer`, `ValueTokenizer`, `HexTokenizer`,
//! and `Base64UrlTokenizer`).
//!
//! Tokens record byte offsets into the source `&str` rather than tracking line
//! and column numbers on every character; line/column locations are computed
//! via [`SyntaxLocation::from_offset`] with [`flan_util::LineTally`] only when
//! constructing a [`SyntaxError`].

use std::sync::atomic::{AtomicU64, Ordering};

use flan_data_model::{MAX_INT_BITS, MAX_STRING_LENGTH, MAX_SYMBOL_LENGTH};
use flan_util::{
    FlanStringAtom, FlanStringAtomBuf, MAX_IDENTIFIER_LENGTH, decode_wtf8_next, exceeds_utf16_len,
    is_unquoted_tag, is_wtf8_boundary,
};
use num_bigint::{BigInt, Sign};

use crate::stream::{StreamOrigin, StreamParseError, StreamUtf8Buf};
use crate::syntax_error::{SyntaxError, SyntaxLocation};

/// Kind of token produced by the FVAL1 tokenizers.
#[derive(Clone, Debug, PartialEq)]
pub enum TokenKind {
    /// End of input.
    End,
    /// Single-character punctuation from FVAL's punctuation set.
    Punctuation(u8),
    /// A word (`[A-Za-z_][0-9A-Za-z_]*`, plus `.` parts in a tag's place and
    /// an optional `@` version part). `is_identifier` is true iff the scan
    /// showed a single run of at most 100 word characters.
    Word {
        /// Whether the word is a single run of at most 100 word characters.
        is_identifier: bool,
    },
    /// A decoded single-line or multi-line string literal.
    String(FlanStringAtom),
    /// A decoded `@name` or `@"..."` symbol literal.
    Symbol(FlanStringAtom),
    /// A greedily scanned number token, classified as an `int`, `float`,
    /// invalid number, or deferred (in a tag's place).
    Number(NumberValue),
    /// A run of word characters inside `#0x[...]`.
    HexRun,
    /// A run of base64 characters (including `+`, `/`, `=`) inside
    /// `#base64[...]`.
    Base64Run,
    /// A leading run in `#0x[...]` or `#base64[...]` that continued across
    /// `.` or `@` (a hash tag candidate, never valid digits).
    TagRun,
}

/// Decoded classification of a [`TokenKind::Number`] token.
#[derive(Clone, Debug, PartialEq)]
pub enum NumberValue {
    /// Valid arbitrary-precision integer (within [`MAX_INT_BITS`]).
    Int(BigInt),
    /// Valid IEEE 754 binary64 float (range checked by the parser).
    Float(f64),
    /// Lexed as a number token but not a valid integer or float literal.
    Invalid,
    /// Scanned in a tag's place (such as a record key); convert only if used
    /// as a value.
    Deferred,
}

/// A scanned token with its byte range in the source text.
#[derive(Clone, Debug)]
pub struct Token {
    /// Token kind.
    pub kind: TokenKind,
    /// Starting byte offset in the source text.
    pub pos: usize,
    /// Ending byte offset (exclusive) in the source text.
    pub end: usize,
}

impl Token {
    /// Returns the raw source slice of this token, or `None` if `self.pos..self.end`
    /// is not a valid UTF-8 byte range in `src`.
    #[inline]
    pub fn text<'a>(&self, src: &'a str) -> Option<&'a str> {
        src.get(self.pos..self.end)
    }

    /// Returns `true` if this token is single-byte punctuation `ch`.
    #[inline]
    pub fn is_punctuation(&self, ch: u8) -> bool {
        matches!(self.kind, TokenKind::Punctuation(c) if c == ch)
    }

    /// Returns `true` if this token is a closing delimiter (`]`, `}`, or `)`).
    #[inline]
    pub fn is_closer(&self) -> bool {
        matches!(self.kind, TokenKind::Punctuation(b']' | b'}' | b')'))
    }
}

/// Reason a string fails the unquoted tag form (`TagSyntax.unquotedFlaw`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TagFlaw {
    /// The tag name portion is not a valid unquoted tag.
    Name,
    /// The version suffix after `@` is not a valid version.
    Version,
}

/// Classifies why `text` is outside the unquoted tag form, or returns `None`
/// if it is valid.
pub fn unquoted_flaw(text: &str) -> Option<TagFlaw> {
    if is_unquoted_tag(text) {
        return None;
    }
    let name = match text.find('@') {
        Some(at) => &text[..at],
        None => text,
    };
    if is_unquoted_tag(name) {
        Some(TagFlaw::Version)
    } else {
        Some(TagFlaw::Name)
    }
}

static NEXT_LEXER_ID: AtomicU64 = AtomicU64::new(1);

/// Saved cursor and tag-place state for backtracking in [`Lexer`].
#[derive(Clone, Copy, Debug)]
pub struct LexerMark {
    lexer_id: u64,
    pos: usize,
    tag_position: Option<usize>,
    tag_expected: bool,
}

enum LexerBuf<'a> {
    Borrowed {
        src: Option<&'a str>,
        bytes: &'a [u8],
        origin: StreamOrigin,
    },
    Streaming(Box<StreamUtf8Buf<'a>>),
}

/// Streaming cursor and tokenizers over an FVAL1 source `&str`, WTF-8 bytes, or
/// incremental [`StreamUtf8Buf`].
pub struct Lexer<'a> {
    id: u64,
    buf: LexerBuf<'a>,
    path: Option<&'a FlanStringAtom>,
    pos: usize,
    token_start: Option<usize>,
    pinned_floor: Option<usize>,
    tag_position: Option<usize>,
    tag_expected: bool,
}

impl<'a> Lexer<'a> {
    /// Creates a new lexer over UTF-8 `src` with optional `path`.
    pub fn new(src: &'a str, path: Option<&'a FlanStringAtom>) -> Self {
        Self::new_with_origin(src, path, StreamOrigin::default())
    }

    /// Creates a new lexer over UTF-8 `src` with optional `path` and a starting
    /// [`StreamOrigin`] (for text continuing a stream after earlier reads).
    pub fn new_with_origin(
        src: &'a str,
        path: Option<&'a FlanStringAtom>,
        origin: StreamOrigin,
    ) -> Self {
        Self {
            id: NEXT_LEXER_ID.fetch_add(1, Ordering::Relaxed),
            buf: LexerBuf::Borrowed {
                src: Some(src),
                bytes: src.as_bytes(),
                origin,
            },
            path,
            pos: 0,
            token_start: None,
            pinned_floor: None,
            tag_position: None,
            tag_expected: false,
        }
    }

    /// Creates a new lexer over WTF-8 `bytes` with a parallel equal-length
    /// UTF-8 `lossy_src` (each 3-byte lone surrogate replaced by 3-byte U+FFFD,
    /// preserving all byte and code-point offsets).
    pub fn new_wtf8_with_lossy(
        bytes: &'a [u8],
        lossy_src: &'a str,
        path: Option<&'a FlanStringAtom>,
        origin: StreamOrigin,
    ) -> Self {
        debug_assert_eq!(bytes.len(), lossy_src.len());
        Self {
            id: NEXT_LEXER_ID.fetch_add(1, Ordering::Relaxed),
            buf: LexerBuf::Borrowed {
                src: Some(lossy_src),
                bytes,
                origin,
            },
            path,
            pos: 0,
            token_start: None,
            pinned_floor: None,
            tag_position: None,
            tag_expected: false,
        }
    }

    /// Creates a new lexer over well-formed WTF-8 `bytes` with optional `path`,
    /// reading code points in token order without prescanning ahead.
    pub(crate) fn new_wtf8(bytes: &'a [u8], path: Option<&'a FlanStringAtom>) -> Self {
        Self {
            id: NEXT_LEXER_ID.fetch_add(1, Ordering::Relaxed),
            buf: LexerBuf::Borrowed {
                src: std::str::from_utf8(bytes).ok(),
                bytes,
                origin: StreamOrigin::default(),
            },
            path,
            pos: 0,
            token_start: None,
            pinned_floor: None,
            tag_position: None,
            tag_expected: false,
        }
    }

    /// Creates a new lexer pulling chunks lazily from a [`StreamUtf8Buf`].
    pub(crate) fn new_streaming(
        stream: StreamUtf8Buf<'a>,
        path: Option<&'a FlanStringAtom>,
    ) -> Self {
        Self {
            id: NEXT_LEXER_ID.fetch_add(1, Ordering::Relaxed),
            buf: LexerBuf::Streaming(Box::new(stream)),
            path,
            pos: 0,
            token_start: None,
            pinned_floor: None,
            tag_position: None,
            tag_expected: false,
        }
    }

    /// Takes any stream or UTF-8 decoding error latched while scanning a
    /// streaming source.
    pub(crate) fn take_stream_error(&mut self) -> Option<StreamParseError> {
        match &mut self.buf {
            LexerBuf::Borrowed { .. } => None,
            LexerBuf::Streaming(s) => s.take_error(),
        }
    }

    #[inline]
    fn bytes(&self) -> &[u8] {
        match &self.buf {
            LexerBuf::Borrowed { bytes, .. } => bytes,
            LexerBuf::Streaming(s) => s.bytes(),
        }
    }

    #[inline]
    fn ensure_at(&mut self, idx: usize) -> bool {
        let floor = self
            .pos
            .min(self.token_start.unwrap_or(self.pos))
            .min(self.pinned_floor.unwrap_or(self.pos));
        match &mut self.buf {
            LexerBuf::Borrowed { bytes, .. } => idx < bytes.len(),
            LexerBuf::Streaming(s) => {
                s.set_rewind_floor(floor);
                s.ensure_at(idx)
            }
        }
    }

    /// Pins the streaming rewind floor at the current position while `f` runs.
    #[inline]
    pub(crate) fn with_pinned_floor<T>(&mut self, f: impl FnOnce(&mut Self) -> T) -> T {
        let prev = self.pinned_floor;
        self.pinned_floor = Some(prev.map_or(self.pos, |p| p.min(self.pos)));
        let res = f(self);
        self.pinned_floor = prev;
        res
    }

    #[inline]
    pub(crate) fn peek_byte_mut(&mut self) -> Option<u8> {
        let pos = self.pos;
        if self.ensure_at(pos) {
            Some(self.bytes()[pos])
        } else {
            None
        }
    }

    #[inline]
    pub(crate) fn peek_byte_at_mut(&mut self, offset: usize) -> Option<u8> {
        let idx = self.pos.checked_add(offset)?;
        if self.ensure_at(idx) {
            Some(self.bytes()[idx])
        } else {
            None
        }
    }

    #[inline]
    pub(crate) fn starts_with_mut(&mut self, s: &str) -> bool {
        let needle = s.as_bytes();
        let pos = self.pos;
        for (i, &expected) in needle.iter().enumerate() {
            if !self.ensure_at(pos + i) || self.bytes()[pos + i] != expected {
                return false;
            }
        }
        true
    }

    /// Saves the lexer's current position and tag-place state.
    #[inline]
    pub fn mark(&self) -> LexerMark {
        LexerMark {
            lexer_id: self.id,
            pos: self.pos,
            tag_position: self.tag_position,
            tag_expected: self.tag_expected,
        }
    }

    /// Restores the lexer's position and tag-place state from `mark` if it
    /// belongs to this lexer and points to a valid WTF-8 code-point boundary.
    /// Returns `false` without changing the cursor otherwise.
    #[inline]
    pub fn reset(&mut self, mark: LexerMark) -> bool {
        if mark.lexer_id == self.id && is_wtf8_boundary(self.bytes(), mark.pos) {
            self.pos = mark.pos;
            self.tag_position = mark.tag_position;
            self.tag_expected = mark.tag_expected;
            true
        } else {
            false
        }
    }

    /// Rewinds or moves the byte cursor to `pos` if `pos` is a valid WTF-8
    /// code-point boundary in the source text, returning `false` without
    /// changing the cursor otherwise.
    #[inline]
    pub fn try_set_pos(&mut self, pos: usize) -> bool {
        if is_wtf8_boundary(self.bytes(), pos) {
            self.pos = pos;
            true
        } else {
            false
        }
    }

    /// Creates another lexer over the same text, at its start, which locates
    /// errors as this one does.
    ///
    /// Panics if this lexer's input is a stream.
    pub fn over_same_text(&self) -> Self {
        let LexerBuf::Borrowed { src, bytes, origin } = self.buf else {
            panic!("Lexer::over_same_text is not available on streaming lexers");
        };
        Self {
            id: NEXT_LEXER_ID.fetch_add(1, Ordering::Relaxed),
            buf: LexerBuf::Borrowed { src, bytes, origin },
            path: self.path,
            pos: 0,
            token_start: None,
            pinned_floor: None,
            tag_position: None,
            tag_expected: false,
        }
    }

    /// Returns the full source text in UTF-8, in which each surrogate of the
    /// source is a `U+FFFD` (see [`Self::new_wtf8_with_lossy`]). So this is for
    /// finding what is ASCII. Any text which a program or a message is to have
    /// is from [`Self::slice_raw_bytes`], whose offsets are the same.
    ///
    /// Panics if this lexer was constructed over non-UTF-8 WTF-8 with no such
    /// text, or over streaming input.
    #[inline]
    pub fn src(&self) -> &'a str {
        match &self.buf {
            LexerBuf::Borrowed { src, .. } => src.expect("Lexer::src requires UTF-8 input"),
            LexerBuf::Streaming(_) => panic!("Lexer::src is not available on streaming lexers"),
        }
    }

    /// Returns a UTF-8 slice for `start..end`, or `None` if out of bounds or
    /// containing unpaired surrogates.
    #[inline]
    pub(crate) fn slice_utf8(&self, start: usize, end: usize) -> Option<&str> {
        let slice = self.bytes().get(start..end)?;
        std::str::from_utf8(slice).ok()
    }

    /// Returns the raw WTF-8 byte slice for `start..end`.
    #[inline]
    pub fn slice_raw_bytes(&self, start: usize, end: usize) -> &[u8] {
        self.bytes().get(start..end).unwrap_or(&[])
    }

    /// Returns the optional source path.
    #[inline]
    pub fn path(&self) -> Option<&'a FlanStringAtom> {
        self.path
    }

    /// Returns the current byte offset.
    #[inline]
    pub fn pos(&self) -> usize {
        self.pos
    }

    /// Advances the byte offset by `n` if `self.pos + n` is a valid WTF-8
    /// code-point boundary in the source text, returning `false` without
    /// changing the cursor otherwise.
    #[inline]
    pub fn try_advance(&mut self, n: usize) -> bool {
        let Some(next) = self.pos.checked_add(n) else {
            return false;
        };
        if n > 0 && !self.ensure_at(next - 1) {
            return false;
        }
        if is_wtf8_boundary(self.bytes(), next) {
            self.pos = next;
            true
        } else {
            false
        }
    }

    /// Consumes and returns the next code point at the cursor, which may be a
    /// surrogate, or returns `None`, only at the end of the text. So a loop which advances with
    /// this always ends.
    #[inline]
    pub fn advance_code_point(&mut self) -> Option<u32> {
        if !self.ensure_at(self.pos) {
            return None;
        }
        let (cp, next) = decode_wtf8_next(self.bytes(), self.pos)
            .expect("the cursor is at a code point of well-formed WTF-8");
        self.pos = next;
        Some(cp)
    }

    /// Returns the byte at the current offset, if any.
    #[inline]
    pub fn peek_byte(&self) -> Option<u8> {
        self.bytes().get(self.pos).copied()
    }

    /// Returns the byte at `self.pos + offset`, if any.
    #[inline]
    pub fn peek_byte_at(&self, offset: usize) -> Option<u8> {
        self.pos
            .checked_add(offset)
            .and_then(|idx| self.bytes().get(idx).copied())
    }

    /// Returns `true` if the remaining text starts with `s`.
    #[inline]
    pub fn starts_with(&self, s: &str) -> bool {
        self.bytes()[self.pos..].starts_with(s.as_bytes())
    }

    /// Computes a [`SyntaxLocation`] for `byte_offset` in the source text.
    #[cold]
    pub fn location_at(&self, byte_offset: usize) -> SyntaxLocation {
        match &self.buf {
            LexerBuf::Borrowed {
                src: Some(utf8),
                origin,
                ..
            } => SyntaxLocation::from_offset_with_origin(utf8, self.path, byte_offset, *origin),
            LexerBuf::Borrowed {
                src: None, bytes, ..
            } => SyntaxLocation::from_wtf8_offset(bytes, self.path, byte_offset),
            LexerBuf::Streaming(s) => s.location_at(byte_offset),
        }
    }

    /// Returns the starting [`StreamOrigin`] if streaming, or default origin.
    #[allow(dead_code)]
    pub(crate) fn origin(&self) -> StreamOrigin {
        match &self.buf {
            LexerBuf::Borrowed { .. } => StreamOrigin::default(),
            LexerBuf::Streaming(s) => s.origin(),
        }
    }

    /// Marks the next token scanned as being in a tag's place (such as a
    /// record key or quant unit), after any whitespace or comments
    /// (`ValueTokenizer.expectTag`).
    #[inline]
    pub fn expect_tag(&mut self) {
        self.tag_expected = true;
    }

    /// Marks the current cursor position as the byte immediately after `#`.
    #[inline]
    pub fn mark_after_hash(&mut self) {
        self.tag_position = Some(self.pos);
    }

    /// Updates and returns whether `start` is a tag position, matching
    /// `ValueTokenizer._impl_next`.
    #[inline]
    pub fn prepare_tag_position(&mut self, start: usize) -> bool {
        if self.tag_expected {
            self.tag_expected = false;
            self.tag_position = Some(start);
        } else if self.tag_position != Some(start) {
            self.tag_position = None;
        }
        self.tag_position == Some(start)
    }

    /// Skips horizontal whitespace (` `, `\t`), `//...` comments (stopping at
    /// the line break), and `/*...*/` comments (which may span lines). Returns
    /// the byte stopped at (or `None` at EOF). Mirrors
    /// `StatementTokenizer.#skipWithinLine`.
    pub fn skip_within_line(&mut self) -> Result<Option<u8>, SyntaxError> {
        while let Some(b) = self.peek_byte_mut() {
            match b {
                b' ' | b'\t' => {
                    self.pos += 1;
                }
                b'/' if self.peek_byte_at_mut(1) == Some(b'/') => {
                    self.pos += 2;
                    while let Some(c) = self.peek_byte_mut() {
                        if c == b'\n' || c == b'\r' {
                            break;
                        }
                        self.pos += 1;
                    }
                }
                b'/' if self.peek_byte_at_mut(1) == Some(b'*') => {
                    let start = self.pos;
                    self.pos += 2;
                    loop {
                        while let Some(c) = self.peek_byte_mut() {
                            if c == b'*' {
                                break;
                            }
                            self.pos += 1;
                        }
                        if self.peek_byte_mut() == Some(b'*')
                            && self.peek_byte_at_mut(1) == Some(b'/')
                        {
                            self.pos += 2;
                            break;
                        }
                        if self.peek_byte_mut().is_none() {
                            return Err(SyntaxError::unterminated_block_comment(
                                self.location_at(start),
                            ));
                        }
                        self.pos += 1;
                    }
                }
                _ => break,
            }
        }
        Ok(self.peek_byte_mut())
    }

    /// Skips whitespace (` `, `\t`, `\n`, `\r`), line comments (`//...`), and
    /// block comments (`/*...*/`).
    pub fn skip_whitespace(&mut self) -> Result<(), SyntaxError> {
        while let Some(b) = self.peek_byte_mut() {
            match b {
                b' ' | b'\t' | b'\n' | b'\r' => {
                    self.pos += 1;
                }
                b'/' if self.peek_byte_at_mut(1) == Some(b'/') => {
                    self.pos += 2;
                    while let Some(c) = self.peek_byte_mut() {
                        if c == b'\n' || c == b'\r' {
                            break;
                        }
                        self.pos += 1;
                    }
                }
                b'/' if self.peek_byte_at_mut(1) == Some(b'*') => {
                    let start = self.pos;
                    self.pos += 2;
                    loop {
                        while let Some(c) = self.peek_byte_mut() {
                            if c == b'*' {
                                break;
                            }
                            self.pos += 1;
                        }
                        if self.peek_byte_mut() == Some(b'*')
                            && self.peek_byte_at_mut(1) == Some(b'/')
                        {
                            self.pos += 2;
                            break;
                        }
                        if self.peek_byte_mut().is_none() {
                            return Err(SyntaxError::unterminated_block_comment(
                                self.location_at(start),
                            ));
                        }
                        self.pos += 1;
                    }
                }
                _ => break,
            }
        }
        Ok(())
    }

    /// Peeks the next ordinary value token without advancing the cursor or
    /// consuming tag-place state.
    pub(crate) fn peek_value_token(&mut self) -> Result<Token, SyntaxError> {
        self.with_pinned_floor(|lex| {
            let saved = lex.mark();
            let result = lex.next_value_token();
            lex.reset(saved);
            result
        })
    }

    /// Reads the next ordinary value token (`ValueTokenizer._impl_next`).
    ///
    /// A tag's place is only the token starting immediately after `#` (with no
    /// intervening whitespace, comments, or parser-consumed prefix such as
    /// `0x`, `base64`, `char`, `quant`, or `.`) or the token after [`Self::expect_tag`].
    pub fn next_value_token(&mut self) -> Result<Token, SyntaxError> {
        self.skip_whitespace()?;
        let start = self.pos;
        if self.peek_byte_mut().is_none() {
            self.tag_expected = false;
            return Ok(Token {
                kind: TokenKind::End,
                pos: start,
                end: start,
            });
        }

        let is_tag = self.prepare_tag_position(start);

        let token = self.scan_value_token(is_tag)?;
        if token.is_punctuation(b'#') {
            self.tag_position = Some(self.pos);
        }
        Ok(token)
    }

    /// Reads the next token in a tag's place (`BaseParser._prot_nextInTagPlace`).
    pub fn next_in_tag_place(&mut self) -> Result<Token, SyntaxError> {
        self.expect_tag();
        self.next_value_token()
    }

    /// Consumes a run of word characters (`[0-9A-Za-z_]*`) at the current
    /// position and returns the slice (used for `#<digit>...` bad-base errors).
    pub fn scan_word_chars_slice(&mut self) -> &str {
        let start = self.pos;
        while self.peek_byte_mut().is_some_and(is_word_byte) {
            self.pos += 1;
        }
        std::str::from_utf8(&self.bytes()[start..self.pos]).expect("word bytes are ASCII")
    }

    /// Scans one ordinary value token at the current cursor position (without
    /// skipping leading whitespace). Used by `StatementTokenizer` after
    /// checking Flan-only tokens and multi-character punctuation.
    pub fn scan_value_token(&mut self, is_tag: bool) -> Result<Token, SyntaxError> {
        let start = self.pos;
        let prev_token_start = self.token_start;
        self.token_start = Some(start);
        let result = self.scan_value_token_inner(start, is_tag);
        self.token_start = prev_token_start;
        result
    }

    fn scan_value_token_inner(&mut self, start: usize, is_tag: bool) -> Result<Token, SyntaxError> {
        let Some(b) = self.peek_byte_mut() else {
            return Ok(Token {
                kind: TokenKind::End,
                pos: start,
                end: start,
            });
        };
        match b {
            b'"' => {
                let s = self.read_string()?;
                Ok(Token {
                    kind: TokenKind::String(s),
                    pos: start,
                    end: self.pos,
                })
            }
            b'@' => self.scan_symbol(start),
            b'0'..=b'9' | b'+' | b'-' => self.scan_number(start, is_tag),
            b'A'..=b'Z' | b'a'..=b'z' | b'_' => {
                let is_run = self.scan_word_rest(is_tag);
                let is_identifier = is_run && (self.pos - start) <= MAX_IDENTIFIER_LENGTH;
                Ok(Token {
                    kind: TokenKind::Word { is_identifier },
                    pos: start,
                    end: self.pos,
                })
            }
            b'[' | b']' | b'{' | b'}' | b'(' | b')' | b',' | b':' | b'*' | b'.' | b';' | b'#' => {
                self.pos += 1;
                Ok(Token {
                    kind: TokenKind::Punctuation(b),
                    pos: start,
                    end: self.pos,
                })
            }
            _ => {
                let (cp, _) =
                    decode_wtf8_next(self.bytes(), start).expect("non-empty valid WTF-8 slice");
                Err(SyntaxError::unexpected_code_point(
                    cp,
                    self.location_at(start),
                ))
            }
        }
    }

    // -----------------------------------------------------------------------
    // HexTokenizer and Base64UrlTokenizer
    // -----------------------------------------------------------------------

    /// Reads the leading token of `#0x[...]` (`HexTokenizer.nextLead`), calling
    /// `fallback` if the next character is neither hex-run nor FVAL punctuation.
    pub fn next_hex_lead_with(
        &mut self,
        fallback: &mut dyn FnMut(&mut Self, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Token, SyntaxError> {
        let token = self.next_hex_token_with(fallback)?;
        if token.kind == TokenKind::HexRun && matches!(self.peek_byte_mut(), Some(b'.' | b'@')) {
            while self.peek_byte_mut().is_some_and(is_hex_tag_run_byte) {
                self.pos += 1;
            }
            return Ok(Token {
                kind: TokenKind::TagRun,
                pos: token.pos,
                end: self.pos,
            });
        }
        Ok(token)
    }

    /// Reads the next token inside `#0x[...]` (`HexTokenizer._impl_next`),
    /// calling `fallback` on characters outside hex-runs and FVAL punctuation.
    pub fn next_hex_token_with(
        &mut self,
        fallback: &mut dyn FnMut(&mut Self, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Token, SyntaxError> {
        self.skip_whitespace()?;
        let start = self.pos;
        if self.peek_byte_mut().is_none() {
            return Ok(Token {
                kind: TokenKind::End,
                pos: start,
                end: start,
            });
        }

        while self.peek_byte_mut().is_some_and(is_word_byte) {
            self.pos += 1;
        }
        if self.pos > start {
            return Ok(Token {
                kind: TokenKind::HexRun,
                pos: start,
                end: self.pos,
            });
        }

        if let Some(p) = self.scan_punctuation(start) {
            return Ok(p);
        }

        self.tag_expected = false;
        self.tag_position = None;
        fallback(self, start, false)
    }

    /// Reads the leading token of `#base64[...]`
    /// (`Base64UrlTokenizer.nextLead`), calling `fallback` on characters
    /// outside base64 runs and FVAL punctuation.
    pub fn next_base64_lead_with(
        &mut self,
        fallback: &mut dyn FnMut(&mut Self, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Token, SyntaxError> {
        let token = self.next_base64_token_with(fallback)?;
        if token.kind == TokenKind::Base64Run && matches!(self.peek_byte_mut(), Some(b'.' | b'@')) {
            while self.peek_byte_mut().is_some_and(is_base64_tag_run_byte) {
                self.pos += 1;
            }
            return Ok(Token {
                kind: TokenKind::TagRun,
                pos: token.pos,
                end: self.pos,
            });
        }
        Ok(token)
    }

    /// Reads the next token inside `#base64[...]`
    /// (`Base64UrlTokenizer._impl_next`), calling `fallback` on characters
    /// outside base64 runs and FVAL punctuation.
    pub fn next_base64_token_with(
        &mut self,
        fallback: &mut dyn FnMut(&mut Self, usize, bool) -> Result<Token, SyntaxError>,
    ) -> Result<Token, SyntaxError> {
        self.skip_whitespace()?;
        let start = self.pos;
        if self.peek_byte_mut().is_none() {
            return Ok(Token {
                kind: TokenKind::End,
                pos: start,
                end: start,
            });
        }

        loop {
            while self.peek_byte_mut().is_some_and(is_base64_run_byte) {
                self.pos += 1;
            }
            // A `/` goes into the run unless it begins a `//` or `/*` comment.
            if self.peek_byte_mut() == Some(b'/')
                && !matches!(self.peek_byte_at_mut(1), Some(b'/' | b'*'))
            {
                self.pos += 1;
                continue;
            }
            break;
        }
        if self.pos > start {
            return Ok(Token {
                kind: TokenKind::Base64Run,
                pos: start,
                end: self.pos,
            });
        }

        if let Some(p) = self.scan_punctuation(start) {
            return Ok(p);
        }

        self.tag_expected = false;
        self.tag_position = None;
        fallback(self, start, false)
    }

    fn scan_punctuation(&mut self, start: usize) -> Option<Token> {
        let b = self.bytes()[start];
        if matches!(
            b,
            b'[' | b']' | b'{' | b'}' | b'(' | b')' | b',' | b':' | b'*' | b'.' | b';' | b'#'
        ) {
            self.pos += 1;
            Some(Token {
                kind: TokenKind::Punctuation(b),
                pos: start,
                end: self.pos,
            })
        } else {
            None
        }
    }

    // -----------------------------------------------------------------------
    // Words, symbols, and numbers (`ValueTokenizer`)
    // -----------------------------------------------------------------------

    fn scan_word_rest(&mut self, is_tag: bool) -> bool {
        let mut is_run = true;
        while self.peek_byte_mut().is_some_and(is_word_byte) {
            self.pos += 1;
        }
        while is_tag
            && self.peek_byte_mut() == Some(b'.')
            && self.peek_byte_at_mut(1).is_some_and(is_word_byte)
        {
            is_run = false;
            self.pos += 1;
            while self.peek_byte_mut().is_some_and(is_word_byte) {
                self.pos += 1;
            }
        }
        if self.peek_byte_mut() == Some(b'@') {
            is_run = false;
            self.pos += 1;
            while self.peek_byte_mut().is_some_and(is_word_byte) {
                self.pos += 1;
            }
        }
        is_run
    }

    fn scan_symbol(&mut self, start: usize) -> Result<Token, SyntaxError> {
        self.pos += 1; // `@`
        if self.peek_byte_mut() == Some(b'"') {
            let name = self.read_string()?;
            if name.code_point_len() > MAX_SYMBOL_LENGTH {
                return Err(SyntaxError::symbol_too_long(
                    MAX_SYMBOL_LENGTH,
                    self.location_at(start),
                ));
            }
            return Ok(Token {
                kind: TokenKind::Symbol(name),
                pos: start,
                end: self.pos,
            });
        }

        let name_pos = self.pos;
        let Some(first) = self.peek_byte_mut() else {
            return Err(SyntaxError::expected(
                "an identifier",
                self.location_at(name_pos),
            ));
        };
        if !is_word_byte(first) {
            return Err(SyntaxError::expected(
                "an identifier",
                self.location_at(name_pos),
            ));
        }

        let is_run = self.scan_word_rest(true);
        let name =
            std::str::from_utf8(&self.bytes()[name_pos..self.pos]).expect("symbol name is ASCII");
        if is_run && is_ident_start_byte(first) && name.len() <= MAX_IDENTIFIER_LENGTH {
            return Ok(Token {
                kind: TokenKind::Symbol(FlanStringAtom::from(name)),
                pos: start,
                end: self.pos,
            });
        }

        match unquoted_flaw(name) {
            None => Ok(Token {
                kind: TokenKind::Symbol(FlanStringAtom::from(name)),
                pos: start,
                end: self.pos,
            }),
            Some(TagFlaw::Name) => Err(SyntaxError::invalid_symbol(
                name,
                self.location_at(name_pos),
            )),
            Some(TagFlaw::Version) => Err(SyntaxError::invalid_symbol_version(
                name,
                self.location_at(name_pos),
            )),
        }
    }

    fn scan_number(&mut self, start: usize, is_tag: bool) -> Result<Token, SyntaxError> {
        if matches!(self.peek_byte_mut(), Some(b'+' | b'-')) {
            self.pos += 1;
        }
        self.scan_number_run();

        let has_exp_sign = {
            let text_so_far =
                std::str::from_utf8(&self.bytes()[start..self.pos]).expect("number run is ASCII");
            matches!(text_so_far.as_bytes().last(), Some(b'e' | b'E'))
                && matches_to_exponent(text_so_far)
        };
        if has_exp_sign && matches!(self.peek_byte_mut(), Some(b'+' | b'-')) {
            self.pos += 1;
            self.scan_number_run();
        }

        let end = self.pos;
        let val = if is_tag {
            NumberValue::Deferred
        } else {
            let num_text =
                std::str::from_utf8(&self.bytes()[start..end]).expect("number token is ASCII");
            self.classify_number(num_text, start)?
        };
        Ok(Token {
            kind: TokenKind::Number(val),
            pos: start,
            end,
        })
    }

    fn scan_number_run(&mut self) {
        while self.peek_byte_mut().is_some_and(is_word_byte) {
            self.pos += 1;
        }
        while self.peek_byte_mut() == Some(b'.')
            && self.peek_byte_at_mut(1).is_some_and(|b| b.is_ascii_digit())
        {
            self.pos += 1;
            while self.peek_byte_mut().is_some_and(is_word_byte) {
                self.pos += 1;
            }
        }
    }

    /// Classifies a scanned number token's text (`ValueTokenizer.#numberFromText`),
    /// enforcing [`MAX_INT_BITS`] for integers.
    /// Classifies a scanned number token slice into an `Int`, `Float`, or
    /// `Invalid` value, enforcing [`MAX_INT_BITS`].
    pub fn classify_number(&self, text: &str, pos: usize) -> Result<NumberValue, SyntaxError> {
        let (negative, unsigned) = match text.as_bytes().first() {
            Some(b'+') => (false, &text[1..]),
            Some(b'-') => (true, &text[1..]),
            _ => (false, text),
        };

        if unsigned == "infinity" {
            return Ok(NumberValue::Float(if negative {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            }));
        }
        if unsigned == "nan" {
            return Ok(if text.len() == unsigned.len() {
                NumberValue::Float(f64::NAN)
            } else {
                NumberValue::Invalid
            });
        }

        // `_` is allowed only inside a number (not at start/end, not adjacent
        // to `.`).
        if unsigned.starts_with('_')
            || unsigned.ends_with('_')
            || unsigned.contains("_.")
            || unsigned.contains("._")
        {
            return Ok(NumberValue::Invalid);
        }

        // Decimal integer: `0` or `[1-9]([0-9_]*[0-9])?`.
        if is_decimal_int(unsigned) {
            let n = self.parse_checked_bigint(negative, unsigned, 10, pos)?;
            return Ok(NumberValue::Int(n));
        }

        // Prefixed hex or binary integer: `0x`/`0X` or `0b`/`0B` + digits/`_`.
        if let Some((radix, body)) = split_prefixed_int(unsigned) {
            let n = self.parse_checked_bigint(negative, body, radix, pos)?;
            return Ok(NumberValue::Int(n));
        }

        // Float literal (after stripping `_`): requires `.` with digits on both
        // sides, or an exponent; no unnecessary leading zero.
        let stripped: String = if unsigned.contains('_') {
            unsigned
                .bytes()
                .filter(|&b| b != b'_')
                .map(char::from)
                .collect()
        } else {
            unsigned.to_string()
        };

        if !is_float_body(&stripped) {
            return Ok(NumberValue::Invalid);
        }
        if stripped.len() >= 2
            && stripped.starts_with('0')
            && stripped.as_bytes()[1].is_ascii_digit()
        {
            return Ok(NumberValue::Invalid);
        }

        let full = if negative {
            format!("-{stripped}")
        } else {
            stripped
        };
        match full.parse::<f64>() {
            Ok(x) => Ok(NumberValue::Float(x)),
            Err(_) => Ok(NumberValue::Invalid),
        }
    }

    fn parse_checked_bigint(
        &self,
        negative: bool,
        body_with_underscores: &str,
        radix: u32,
        pos: usize,
    ) -> Result<BigInt, SyntaxError> {
        let digits: std::borrow::Cow<'_, str> = if body_with_underscores.contains('_') {
            std::borrow::Cow::Owned(
                body_with_underscores
                    .bytes()
                    .filter(|&b| b != b'_')
                    .map(char::from)
                    .collect(),
            )
        } else {
            std::borrow::Cow::Borrowed(body_with_underscores)
        };

        let trimmed = digits.trim_start_matches('0');
        if trimmed.is_empty() {
            return Ok(BigInt::from(0));
        }

        // Fast lower-bound bit check before converting very long digit runs.
        let least_bits: u64 = match radix {
            16 => (trimmed.len() as u64 - 1) * 4 + 1,
            2 => trimmed.len() as u64,
            10 => ((trimmed.len() as f64 - 1.0) * std::f64::consts::LOG2_10).floor() as u64,
            _ => unreachable!(),
        };
        if least_bits > MAX_INT_BITS {
            return Err(SyntaxError::int_too_large(
                MAX_INT_BITS,
                self.location_at(pos),
            ));
        }

        let magnitude = BigInt::parse_bytes(trimmed.as_bytes(), radix)
            .expect("digits already validated for radix");
        if magnitude.bits() > MAX_INT_BITS {
            return Err(SyntaxError::int_too_large(
                MAX_INT_BITS,
                self.location_at(pos),
            ));
        }

        if negative {
            Ok(BigInt::from_biguint(Sign::Minus, magnitude.into_parts().1))
        } else {
            Ok(magnitude)
        }
    }

    // -----------------------------------------------------------------------
    // StringTokenizer (single-line and multi-line strings)
    // -----------------------------------------------------------------------

    fn read_string(&mut self) -> Result<FlanStringAtom, SyntaxError> {
        debug_assert_eq!(self.peek_byte(), Some(b'"'));
        let token_start = self.pos;
        self.pos += 1;

        if self.peek_byte_mut() == Some(b'"') && self.peek_byte_at_mut(1) == Some(b'"') {
            return self.read_multiline_string(token_start);
        }

        let mut buf = FlanStringAtomBuf::new();
        loop {
            let run_start = self.pos;
            while self.peek_byte_mut().is_some_and(is_single_line_string_byte) {
                self.pos += 1;
            }
            if exceeds_utf16_len(&self.bytes()[token_start..self.pos], MAX_STRING_LENGTH) {
                return Err(SyntaxError::token_too_long(
                    MAX_STRING_LENGTH,
                    self.location_at(token_start),
                ));
            }
            if self.pos > run_start {
                buf.push_utf8_bytes(&self.bytes()[run_start..self.pos]);
            }

            match self.peek_byte_mut() {
                Some(b'"') => {
                    self.pos += 1;
                    if exceeds_utf16_len(&self.bytes()[token_start..self.pos], MAX_STRING_LENGTH) {
                        return Err(SyntaxError::token_too_long(
                            MAX_STRING_LENGTH,
                            self.location_at(token_start),
                        ));
                    }
                    return Ok(buf.into_atom());
                }
                Some(b'\\') => {
                    self.scan_escape(&mut buf)?;
                    if exceeds_utf16_len(&self.bytes()[token_start..self.pos], MAX_STRING_LENGTH) {
                        return Err(SyntaxError::token_too_long(
                            MAX_STRING_LENGTH,
                            self.location_at(token_start),
                        ));
                    }
                }
                None | Some(b'\n' | b'\r') => {
                    return Err(SyntaxError::unterminated_string(self.location_at(self.pos)));
                }
                Some(b) => {
                    return Err(SyntaxError::string_control_character(
                        u32::from(b),
                        self.location_at(self.pos),
                    ));
                }
            }
        }
    }

    fn read_multiline_string(&mut self, token_start: usize) -> Result<FlanStringAtom, SyntaxError> {
        let mut count = 1usize;
        while self.peek_byte_mut() == Some(b'"') {
            self.pos += 1;
            count += 1;
        }

        if !self.consume_line_break() {
            return if self.peek_byte_mut().is_none() {
                Err(SyntaxError::unterminated_string(self.location_at(self.pos)))
            } else {
                Err(SyntaxError::expected(
                    "a line break after the opening quotes of a multi-line string",
                    self.location_at(self.pos),
                ))
            };
        }

        let content_start = self.pos;
        let indentation = self.scan_to_closing_run(count);
        if exceeds_utf16_len(&self.bytes()[token_start..self.pos], MAX_STRING_LENGTH) {
            return Err(SyntaxError::token_too_long(
                MAX_STRING_LENGTH,
                self.location_at(token_start),
            ));
        }
        self.pos = content_start;

        let mut buf = FlanStringAtomBuf::new();
        let mut has_lines = false;
        let mut owes_newline = false;

        loop {
            let line_pos = self.pos;
            let leading_range = self.scan_indent_range();
            let lead_at = self.pos;
            let has_dash =
                self.peek_byte_mut() == Some(b'-') && self.peek_byte_at_mut(1) == Some(b'"');

            let mut lead_quotes_start = lead_at;
            let mut has_lead_quotes = false;

            if has_dash || self.peek_byte_mut() == Some(b'"') {
                if has_dash {
                    self.pos += 1;
                }
                let q_start = self.pos;
                while self.peek_byte_mut() == Some(b'"') {
                    self.pos += 1;
                }
                let q_len = self.pos - q_start;
                if q_len == count {
                    if !has_dash {
                        if owes_newline {
                            buf.push_char('\n');
                        }
                    } else if !has_lines {
                        return Err(SyntaxError::multi_line_string_dash_no_lines(
                            self.location_at(lead_at),
                        ));
                    } else if !owes_newline {
                        return Err(SyntaxError::multi_line_string_dash_no_newline(
                            self.location_at(lead_at),
                        ));
                    }
                    return Ok(buf.into_atom());
                } else if q_len > count {
                    return Err(SyntaxError::multi_line_string_quotes(
                        q_len,
                        count,
                        has_dash,
                        self.location_at(lead_at),
                    ));
                }
                lead_quotes_start = lead_at;
                has_lead_quotes = true;
            }
            let lead_quotes_end = self.pos;
            let next_is_break = matches!(self.peek_byte_mut(), Some(b'\n' | b'\r'));

            let extra_indent_range = if let Some(ref ind_range) = indentation {
                let bytes = self.bytes();
                let leading = &bytes[leading_range.clone()];
                let ind = &bytes[ind_range.clone()];
                if leading.starts_with(ind) {
                    (leading_range.start + ind.len())..leading_range.end
                } else {
                    let is_blank_line = !has_lead_quotes && next_is_break;
                    if !is_blank_line {
                        return Err(SyntaxError::multi_line_string_indentation(
                            self.location_at(line_pos),
                        ));
                    }
                    0..0
                }
            } else {
                0..0
            };

            if owes_newline {
                buf.push_char('\n');
            }
            if !extra_indent_range.is_empty() {
                let s = std::str::from_utf8(&self.bytes()[extra_indent_range])
                    .expect("indent bytes are ASCII");
                buf.push_str(s);
            }
            if has_lead_quotes && lead_quotes_end > lead_quotes_start {
                let s = std::str::from_utf8(&self.bytes()[lead_quotes_start..lead_quotes_end])
                    .expect("leading quotes are ASCII");
                buf.push_str(s);
            }

            has_lines = true;
            owes_newline = self.scan_multiline_line_rest(&mut buf)?;
        }
    }

    fn scan_to_closing_run(&mut self, count: usize) -> Option<std::ops::Range<usize>> {
        loop {
            let indentation = self.scan_indent_range();
            let has_dash =
                self.peek_byte_mut() == Some(b'-') && self.peek_byte_at_mut(1) == Some(b'"');
            if has_dash || self.peek_byte_mut() == Some(b'"') {
                if has_dash {
                    self.pos += 1;
                }
                let q_start = self.pos;
                while self.peek_byte_mut() == Some(b'"') {
                    self.pos += 1;
                }
                let q_len = self.pos - q_start;
                if q_len >= count {
                    return (q_len == count).then_some(indentation);
                }
            }
            while let Some(b) = self.peek_byte_mut() {
                if b == b'\n' || b == b'\r' {
                    break;
                }
                self.pos += 1;
            }
            if !self.consume_line_break() {
                return None;
            }
        }
    }

    fn scan_multiline_line_rest(
        &mut self,
        buf: &mut FlanStringAtomBuf,
    ) -> Result<bool, SyntaxError> {
        loop {
            let run_start = self.pos;
            while self.peek_byte_mut().is_some_and(is_multiline_line_byte) {
                self.pos += 1;
            }
            if self.pos > run_start {
                buf.push_utf8_bytes(&self.bytes()[run_start..self.pos]);
            }

            match self.peek_byte_mut() {
                Some(b'\\') => {
                    if matches!(self.peek_byte_at_mut(1), Some(b'\n' | b'\r')) {
                        self.pos += 1;
                        self.consume_line_break();
                        return Ok(false);
                    }
                    self.scan_escape(buf)?;
                }
                Some(b'\n' | b'\r') => {
                    self.consume_line_break();
                    return Ok(true);
                }
                None => {
                    return Err(SyntaxError::unterminated_string(self.location_at(self.pos)));
                }
                Some(b) => {
                    return Err(SyntaxError::string_control_character(
                        u32::from(b),
                        self.location_at(self.pos),
                    ));
                }
            }
        }
    }

    fn scan_indent_range(&mut self) -> std::ops::Range<usize> {
        let start = self.pos;
        while matches!(self.peek_byte_mut(), Some(b' ' | b'\t')) {
            self.pos += 1;
        }
        start..self.pos
    }

    fn consume_line_break(&mut self) -> bool {
        match self.peek_byte_mut() {
            Some(b'\n') => {
                self.pos += 1;
                true
            }
            Some(b'\r') => {
                self.pos += if self.peek_byte_at_mut(1) == Some(b'\n') {
                    2
                } else {
                    1
                };
                true
            }
            _ => false,
        }
    }

    fn scan_escape(&mut self, buf: &mut FlanStringAtomBuf) -> Result<(), SyntaxError> {
        let esc_pos = self.pos;
        self.pos += 1; // `\`
        match self.peek_byte_mut() {
            Some(b'\\') => {
                self.pos += 1;
                buf.push_char('\\');
                Ok(())
            }
            Some(b'"') => {
                self.pos += 1;
                buf.push_char('"');
                Ok(())
            }
            Some(b'n') => {
                self.pos += 1;
                buf.push_char('\n');
                Ok(())
            }
            Some(b't') => {
                self.pos += 1;
                buf.push_char('\t');
                Ok(())
            }
            Some(b'r') => {
                self.pos += 1;
                buf.push_char('\r');
                Ok(())
            }
            Some(b'e') => {
                self.pos += 1;
                buf.push_char('\x1b');
                Ok(())
            }
            Some(b'u') => {
                self.pos += 1;
                if self.peek_byte_mut() != Some(b'{') {
                    return Err(SyntaxError::expected(
                        "`{` after `\\u`",
                        self.location_at(esc_pos),
                    ));
                }
                self.pos += 1; // `{`
                let first = self.scan_hex_digits_range();
                if first.is_empty() {
                    return Err(SyntaxError::invalid_unicode_escape(
                        self.location_at(esc_pos),
                    ));
                }
                if self.peek_byte_mut() == Some(b'}') {
                    self.pos += 1;
                    return self.push_unicode_hex_range(first, esc_pos, buf);
                }

                // Multiple code points separated by ` *, *`. Validate full
                // syntax before checking individual code point ranges.
                let mut hexes = vec![first];
                loop {
                    while self.peek_byte_mut() == Some(b' ') {
                        self.pos += 1;
                    }
                    if self.peek_byte_mut() != Some(b',') {
                        return Err(SyntaxError::invalid_unicode_escape(
                            self.location_at(esc_pos),
                        ));
                    }
                    self.pos += 1;
                    while self.peek_byte_mut() == Some(b' ') {
                        self.pos += 1;
                    }
                    let hex = self.scan_hex_digits_range();
                    if hex.is_empty() {
                        return Err(SyntaxError::invalid_unicode_escape(
                            self.location_at(esc_pos),
                        ));
                    }
                    hexes.push(hex);
                    if self.peek_byte_mut() == Some(b'}') {
                        self.pos += 1;
                        break;
                    }
                }
                for hex in hexes {
                    self.push_unicode_hex_range(hex, esc_pos, buf)?;
                }
                Ok(())
            }
            None | Some(b'\n' | b'\r') => {
                Err(SyntaxError::unterminated_string(self.location_at(esc_pos)))
            }
            Some(_) => {
                let (cp, _) =
                    decode_wtf8_next(self.bytes(), self.pos).expect("non-empty valid WTF-8 slice");
                Err(SyntaxError::invalid_escape_code_point(
                    cp,
                    self.location_at(esc_pos),
                ))
            }
        }
    }

    fn scan_hex_digits_range(&mut self) -> std::ops::Range<usize> {
        let start = self.pos;
        while self.peek_byte_mut().is_some_and(|b| b.is_ascii_hexdigit()) {
            self.pos += 1;
        }
        start..self.pos
    }

    fn push_unicode_hex_range(
        &self,
        range: std::ops::Range<usize>,
        esc_pos: usize,
        buf: &mut FlanStringAtomBuf,
    ) -> Result<(), SyntaxError> {
        let hex = std::str::from_utf8(&self.bytes()[range]).expect("hex digits are ASCII");
        let trimmed = hex.trim_start_matches('0');
        let cp = if trimmed.is_empty() {
            0u32
        } else if trimmed.len() > 6 {
            return Err(SyntaxError::code_point_out_of_range(
                hex,
                self.location_at(esc_pos),
            ));
        } else {
            u32::from_str_radix(trimmed, 16).expect("validated hex digits")
        };
        if buf.push_code_point(cp).is_err() {
            return Err(SyntaxError::code_point_out_of_range(
                hex,
                self.location_at(esc_pos),
            ));
        }
        Ok(())
    }
}

/// Default fallback for [`Lexer::next_hex_token_with`] and
/// [`Lexer::next_base64_token_with`], matching `ValueTokenizer`.
pub fn default_digit_fallback(
    lexer: &mut Lexer<'_>,
    _start: usize,
    _after_operand: bool,
) -> Result<Token, SyntaxError> {
    lexer.tag_expected = false;
    lexer.tag_position = None;
    lexer.scan_value_token(false)
}

/// Returns `true` if `b` is an ASCII word byte (`[0-9A-Za-z_]`).
#[inline]
pub const fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[inline]
const fn is_ident_start_byte(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

#[inline]
const fn is_single_line_string_byte(b: u8) -> bool {
    b >= 0x80 || b == b'\t' || (b >= 0x20 && b <= 0x7e && b != b'"' && b != b'\\')
}

#[inline]
const fn is_multiline_line_byte(b: u8) -> bool {
    b >= 0x80 || b == b'\t' || (b >= 0x20 && b <= 0x7e && b != b'\\')
}

#[inline]
const fn is_hex_tag_run_byte(b: u8) -> bool {
    is_word_byte(b) || b == b'.' || b == b'@'
}

#[inline]
const fn is_base64_run_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'+' | b'=')
}

#[inline]
const fn is_base64_tag_run_byte(b: u8) -> bool {
    is_base64_run_byte(b) || b == b'.' || b == b'@'
}

/// Matches `^[+-]?(?![0-9]*[xXbB])[0-9_.]*[eE]$`.
fn matches_to_exponent(text: &str) -> bool {
    let bytes = text.as_bytes();
    let rest = match bytes.first() {
        Some(b'+' | b'-') => &bytes[1..],
        _ => bytes,
    };
    let Some((last, prefix)) = rest.split_last() else {
        return false;
    };
    matches!(last, b'e' | b'E')
        && prefix
            .iter()
            .all(|&b| b.is_ascii_digit() || b == b'_' || b == b'.')
}

/// Matches `0` or `[1-9]([0-9_]*[0-9])?`.
fn is_decimal_int(unsigned: &str) -> bool {
    let bytes = unsigned.as_bytes();
    match bytes {
        [b'0'] => true,
        [first, rest @ ..] if (b'1'..=b'9').contains(first) => {
            rest.iter().all(|&b| b.is_ascii_digit() || b == b'_')
                && !matches!(rest.last(), Some(b'_'))
        }
        _ => false,
    }
}

/// Checks `0x`/`0X` or `0b`/`0B` prefixed integer syntax (`ValueTokenizer.#isPrefixedInt`).
fn split_prefixed_int(unsigned: &str) -> Option<(u32, &str)> {
    let bytes = unsigned.as_bytes();
    if bytes.len() <= 2 || bytes[0] != b'0' || *bytes.last().unwrap() == b'_' {
        return None;
    }
    let body = &unsigned[2..];
    match bytes[1] {
        b'x' | b'X' => {
            if body.bytes().all(|b| b.is_ascii_hexdigit() || b == b'_') {
                Some((16, body))
            } else {
                None
            }
        }
        b'b' | b'B' => {
            if body.bytes().all(|b| matches!(b, b'0' | b'1' | b'_')) {
                Some((2, body))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Matches `^[0-9]+(\.[0-9]+([eE][+-]?[0-9]+)?|[eE][+-]?[0-9]+)$`.
fn is_float_body(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    let int_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == int_start {
        return false;
    }
    let mut has_dot_or_exp = false;
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == frac_start {
            return false;
        }
        has_dot_or_exp = true;
    }
    if i < bytes.len() && matches!(bytes[i], b'e' | b'E') {
        i += 1;
        if i < bytes.len() && matches!(bytes[i], b'+' | b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
        has_dot_or_exp = true;
    }
    has_dot_or_exp && i == bytes.len()
}

#[cfg(test)]
mod tests {
    use flan_util::FlanStringAtom;

    use super::Lexer;

    #[test]
    fn checked_position_setters_reject_mid_char_and_oob_offsets() {
        // "é" is 2 UTF-8 bytes (0xc3 0xa9).
        let mut lex = Lexer::new("éx", None);
        assert_eq!(lex.pos(), 0);
        assert!(!lex.try_set_pos(1));
        assert_eq!(lex.pos(), 0);
        assert!(!lex.try_advance(1));
        assert_eq!(lex.pos(), 0);
        assert!(!lex.try_set_pos(99));
        assert_eq!(lex.pos(), 0);
        assert!(lex.try_advance(2));
        assert_eq!(lex.pos(), 2);
        assert_eq!(lex.advance_code_point(), Some(u32::from('x')));
        assert_eq!(lex.pos(), 3);
        assert_eq!(lex.advance_code_point(), None);
        assert!(lex.try_set_pos(0));
        assert_eq!(lex.advance_code_point(), Some(u32::from('é')));
        assert_eq!(lex.pos(), 2);

        // A mark from another lexer must not move this lexer onto an invalid
        // byte offset or cause `advance_code_point()` to panic.
        let mut other = Lexer::new("ab", None);
        assert!(other.try_advance(1));
        let foreign_mark = other.mark();
        let mut euro = Lexer::new("€", None);
        assert!(!euro.reset(foreign_mark));
        assert_eq!(euro.pos(), 0);
        assert_eq!(euro.advance_code_point(), Some(u32::from('€')));

        // `location_at` clamps and aligns mid-char / out-of-bounds offsets.
        let euro_loc = Lexer::new("€", None).location_at(1);
        assert_eq!(euro_loc.line, Some(1));
        assert_eq!(euro_loc.column, Some(1));
        let oob_loc = crate::SyntaxLocation::from_offset("ab", None, 5);
        assert_eq!(oob_loc.line, Some(1));
        assert_eq!(oob_loc.column, Some(3));

        // `scan_value_token` derives start from cursor, handles EOF, `peek_byte_at`
        // uses checked addition, and `Token::text` checks bounds safely.
        let mut lex2 = Lexer::new("é;", None);
        assert!(lex2.scan_value_token(false).is_err());
        assert_eq!(lex2.pos(), 0);
        assert!(lex2.try_advance(2));
        let semi = lex2.scan_value_token(false).unwrap();
        assert_eq!(semi.text("é;"), Some(";"));
        assert_eq!(semi.text("x"), None);
        assert_eq!(lex2.pos(), 3);
        let eof = lex2.scan_value_token(false).unwrap();
        assert_eq!(eof.kind, crate::lexer::TokenKind::End);

        let mut lex3 = Lexer::new("ab", None);
        assert!(lex3.try_advance(1));
        assert_eq!(lex3.peek_byte_at(usize::MAX), None);
    }

    #[test]
    fn advances_over_any_code_point() {
        // Both halves of a pair, side by side, and what is of each length.
        let cps = [
            0xd83d, 0x41, 0xde00, 0xd83d, 0xde00, 0xe9, 0xffff, 0x1f600, 0,
        ];
        let text = FlanStringAtom::from_code_points(cps).unwrap();
        let bytes = text.to_utf8_bytes();
        let mut lex = Lexer::new_wtf8(&bytes, None);
        for cp in cps {
            assert_eq!(lex.advance_code_point(), Some(cp));
        }
        assert_eq!(lex.pos(), bytes.len());
        assert_eq!(lex.advance_code_point(), None);
    }
}
