//! Streaming Flan statement lexer, based on the JS reference's
//! `StatementTokenizer` and `LineEndTokenizer`, wrapping
//! [`flan_fval1::lexer::Lexer`].

use std::collections::HashSet;

use flan_fval1::SyntaxError;
use flan_fval1::SyntaxLocation;
use flan_fval1::internal::{Lexer, LexerMark, NumberValue, Token, TokenKind, is_word_byte};
use flan_util::Wtf8String;

/// Kind of token produced by [`StatementLexer`].
#[derive(Clone, Debug, PartialEq)]
pub enum FlanTokenKind {
    /// End of input or a line break in line mode.
    End,
    /// Punctuation or operator from Flan's punctuation set.
    Punct(&'static str),
    /// A word (`[A-Za-z_][0-9A-Za-z_]*`, plus `.`/`@` parts in a tag's place).
    Word {
        /// Whether the word is a single identifier run of at most 100 chars.
        is_identifier: bool,
    },
    /// A decoded single-line or multi-line string literal.
    String(Wtf8String),
    /// A decoded `@name` or `@"..."` symbol literal.
    Symbol(Wtf8String),
    /// A greedily scanned number token.
    Number(NumberValue),
    /// Opening backtick of a template literal (not yet supported).
    TemplateOpen,
    /// Opening `---` of a doc comment (not yet supported).
    DocComment,
}

/// A scanned Flan token with its byte range in the source text.
#[derive(Clone, Debug)]
pub struct FlanToken {
    /// Token kind.
    pub kind: FlanTokenKind,
    /// Starting byte offset in source.
    pub pos: usize,
    /// Ending byte offset (exclusive) in source.
    pub end: usize,
}

impl FlanToken {
    /// Returns the raw source slice of this token.
    #[inline]
    pub fn text<'a>(&self, src: &'a str) -> &'a str {
        &src[self.pos..self.end]
    }

    /// Returns `true` if this token is the exact punctuation `s`.
    #[inline]
    pub fn is_punct(&self, s: &str) -> bool {
        matches!(self.kind, FlanTokenKind::Punct(p) if p == s)
    }

    /// Returns `true` if this token is a closing delimiter (`)`, `]`, or `}`).
    #[inline]
    pub fn is_closer(&self) -> bool {
        matches!(self.kind, FlanTokenKind::Punct(")" | "]" | "}"))
    }

    /// Returns `true` if this token is a word with text `w`.
    #[inline]
    pub fn is_word(&self, src: &str, w: &str) -> bool {
        matches!(self.kind, FlanTokenKind::Word { .. }) && self.text(src) == w
    }

    /// Converts a value-compatible token to a [`flan_fval1::lexer::Token`] for
    /// delegating tag or number checks to `flan_fval1::parser`.
    pub fn to_fval_token(&self) -> Option<Token> {
        let kind = match &self.kind {
            FlanTokenKind::End => TokenKind::End,
            FlanTokenKind::Punct(p) if p.len() == 1 => TokenKind::Punctuation(p.as_bytes()[0]),
            FlanTokenKind::Word { is_identifier } => TokenKind::Word {
                is_identifier: *is_identifier,
            },
            FlanTokenKind::String(s) => TokenKind::String(s.clone()),
            FlanTokenKind::Symbol(s) => TokenKind::Symbol(s.clone()),
            FlanTokenKind::Number(n) => TokenKind::Number(n.clone()),
            _ => return None,
        };
        Some(Token {
            kind,
            pos: self.pos,
            end: self.end,
        })
    }
}

/// Saved line-mode state for [`StatementLexer::save_line_mode`] and
/// [`StatementLexer::restore_line_mode`].
#[derive(Clone, Copy, Debug)]
pub struct LineModeState {
    line_mode: bool,
    opener: Option<usize>,
}

/// Saved cursor mark for lookahead backtracking in [`StatementLexer`].
#[derive(Clone, Copy, Debug)]
pub struct StatementMark {
    inner: LexerMark,
    last_token_end: usize,
}

/// Streaming Flan statement tokenizer, wrapping `flan_fval1`'s `Lexer`
/// with statement line mode, Flan's multi-character punctuation set, and
/// context-sensitive `+`/`-` sign handling.
pub struct StatementLexer<'a> {
    inner: Lexer<'a>,
    line_mode: bool,
    line_mode_opener: Option<usize>,
    last_ends_operand: bool,
    last_end: Option<usize>,
    last_token_end: usize,
    last_sign_at: Option<usize>,
    last_sign_is_operator: bool,
    operator_signs: HashSet<usize>,
}

impl<'a> StatementLexer<'a> {
    /// Creates a new statement lexer over `src` with optional `path`.
    pub fn new(src: &'a str, path: Option<&'a str>) -> Self {
        Self {
            inner: Lexer::new(src, path),
            line_mode: false,
            line_mode_opener: None,
            last_ends_operand: false,
            last_end: None,
            last_token_end: 0,
            last_sign_at: None,
            last_sign_is_operator: false,
            operator_signs: HashSet::new(),
        }
    }

    /// Returns the underlying FVAL1 lexer by shared reference.
    #[inline]
    pub fn inner(&self) -> &Lexer<'a> {
        &self.inner
    }

    /// Returns the underlying FVAL1 lexer by mutable reference.
    #[inline]
    pub fn inner_mut(&mut self) -> &mut Lexer<'a> {
        &mut self.inner
    }

    /// Returns the full source text.
    #[inline]
    pub fn src(&self) -> &'a str {
        self.inner.src()
    }

    /// Returns the current byte offset.
    #[inline]
    pub fn pos(&self) -> usize {
        self.inner.pos()
    }

    /// Rewinds the byte offset to `pos` if it is a valid character boundary
    /// (mirroring `CharStream.resetToken`).
    #[inline]
    pub fn set_pos(&mut self, pos: usize) {
        assert!(
            self.inner.try_set_pos(pos),
            "invalid statement lexer offset {pos}"
        );
    }

    /// Returns the exclusive byte offset at the end of the last non-`End` token
    /// consumed (or delegated operand end).
    #[inline]
    pub fn last_token_end(&self) -> usize {
        self.last_token_end
    }

    /// Sets the recorded end of the last consumed non-`End` token (used when
    /// rewinding a consumed lookahead token).
    #[inline]
    pub fn set_last_token_end(&mut self, end: usize) {
        self.last_token_end = end;
    }

    /// Saves the cursor position and tag-place state for lookahead.
    #[inline]
    pub fn mark(&self) -> StatementMark {
        StatementMark {
            inner: self.inner.mark(),
            last_token_end: self.last_token_end,
        }
    }

    /// Restores the cursor position and tag-place state from `mark` if it
    /// belongs to this lexer.
    #[inline]
    pub fn reset(&mut self, mark: StatementMark) -> bool {
        if self.inner.reset(mark.inner) {
            self.last_token_end = mark.last_token_end;
            true
        } else {
            false
        }
    }

    /// Computes a [`SyntaxLocation`] for `byte_offset`.
    #[cold]
    pub fn location_at(&self, byte_offset: usize) -> SyntaxLocation {
        self.inner.location_at(byte_offset)
    }

    /// Turns line mode on (`StatementTokenizer.endAtLineBreaks`).
    #[inline]
    pub fn end_at_line_breaks(&mut self) {
        self.line_mode = true;
        self.line_mode_opener = None;
    }

    /// Turns line mode back on if `opener_pos` is the opener that turned it off
    /// (`StatementTokenizer.resumeAtLineBreaks`).
    #[inline]
    pub fn resume_at_line_breaks(&mut self, opener_pos: usize) {
        if self.line_mode_opener == Some(opener_pos) {
            self.end_at_line_breaks();
        }
    }

    /// Saves the current line-mode state (`StatementTokenizer.saveLineMode`).
    #[inline]
    pub fn save_line_mode(&self) -> LineModeState {
        LineModeState {
            line_mode: self.line_mode,
            opener: self.line_mode_opener,
        }
    }

    /// Restores line-mode state and resumes if `opener_pos` turned it off
    /// (`LanguageValueParser._prot_restoreLineMode`).
    #[inline]
    pub fn restore_line_mode(&mut self, state: LineModeState, opener_pos: usize) {
        self.line_mode = state.line_mode;
        self.line_mode_opener = state.opener;
        self.resume_at_line_breaks(opener_pos);
    }

    /// Saves and turns off line mode (`LanguageValueParser._prot_suspendLineMode`).
    #[allow(dead_code)]
    #[inline]
    pub fn suspend_line_mode(&mut self) -> LineModeState {
        let state = self.save_line_mode();
        self.line_mode = false;
        self.line_mode_opener = None;
        state
    }

    /// Restores line-mode state saved by [`Self::save_line_mode`] or
    /// [`Self::suspend_line_mode`] without checking an opener position
    /// (`LanguageValueParser._prot_unsuspendLineMode`).
    #[inline]
    pub fn unsuspend_line_mode(&mut self, state: LineModeState) {
        self.line_mode = state.line_mode;
        self.line_mode_opener = state.opener;
    }

    /// Notes that an operand ended at the current cursor position (for forms
    /// delegated to `flan_fval1::parser` such as `#0x[...]`, `#base64[...]`,
    /// and `#quant[...]`), matching `StatementTokenizer.markOperandEnd`.
    #[inline]
    pub fn mark_operand_end(&mut self) {
        self.last_ends_operand = true;
        self.last_end = Some(self.inner.pos());
        self.last_token_end = self.inner.pos();
    }

    /// Skips all whitespace and comments, including line breaks.
    #[inline]
    pub fn skip_whitespace(&mut self) -> Result<(), SyntaxError> {
        self.inner.skip_whitespace()
    }

    /// Skips leading whitespace/comments according to line mode, turning line
    /// mode off if an opening `(`, `[`, or `{` is reached.
    pub fn skip_leading(&mut self) -> Result<(), SyntaxError> {
        if !self.line_mode {
            self.inner.skip_whitespace()?;
            return Ok(());
        }
        let c = self.inner.skip_within_line()?;
        if matches!(c, Some(b'(' | b'[' | b'{')) {
            self.line_mode = false;
            self.line_mode_opener = Some(self.inner.pos());
        }
        Ok(())
    }

    /// Skips leading whitespace/comments (respecting line mode) without
    /// scanning the next token, matching `BaseTokenizer.atEnd()`.
    pub fn skip_to_token(&mut self) -> Result<(), SyntaxError> {
        self.skip_leading()
    }

    /// Peeks the next token without consuming it (`BaseTokenizer.peek()`).
    pub fn peek_token(&mut self) -> Result<FlanToken, SyntaxError> {
        let saved_mark = self.inner.mark();
        let saved_last_token_end = self.last_token_end;
        let saved_last_ends_operand = self.last_ends_operand;
        let saved_last_end = self.last_end;
        let tok = self.next_token()?;
        self.inner.reset(saved_mark);
        self.last_token_end = saved_last_token_end;
        self.last_ends_operand = saved_last_ends_operand;
        self.last_end = saved_last_end;
        Ok(tok)
    }

    /// Reads and consumes the next token (`StatementTokenizer.next()`).
    pub fn next_token(&mut self) -> Result<FlanToken, SyntaxError> {
        let token = self.scan_next_inner()?;
        self.last_ends_operand = ends_operand(&token);
        self.last_end = Some(self.inner.pos());
        if token.kind != FlanTokenKind::End {
            self.last_token_end = token.end;
        }
        Ok(token)
    }

    /// Reads the next token in a tag's place (record key, quant unit, etc.).
    pub fn next_in_tag_place(&mut self) -> Result<FlanToken, SyntaxError> {
        self.inner.expect_tag();
        self.next_token()
    }

    fn scan_next_inner(&mut self) -> Result<FlanToken, SyntaxError> {
        self.skip_leading()?;
        let start = self.inner.pos();
        let Some(b) = self.inner.peek_byte() else {
            return Ok(FlanToken {
                kind: FlanTokenKind::End,
                pos: start,
                end: start,
            });
        };

        // In line mode, an unskipped `\n` or `\r` ends the statement without
        // consuming the line break (`LineEndTokenizer`).
        if self.line_mode && (b == b'\n' || b == b'\r') {
            return Ok(FlanToken {
                kind: FlanTokenKind::End,
                pos: start,
                end: start,
            });
        }

        // Prepare tag-place state just like `ValueTokenizer._impl_next`.
        let in_tag = self.inner.prepare_tag_position(start);

        // Template opener (backtick): `TemplateTokenizer.readOpener`.
        if b == b'`' {
            return self.scan_template_opener(start);
        }

        // Doc comment (`---`): `DocCommentTokenizer.readDocComment`.
        if b == b'-' && self.inner.starts_with("---") {
            return self.scan_doc_comment(start);
        }

        // Bare sign or operator sign (`+`, `+=`, `-`, `-=`): bypasses FVAL1
        // number scanning, matching `StatementTokenizer._impl_next`.
        if self.is_bare_sign() || self.is_operator_sign(start) {
            let punct = if b == b'+' {
                if self.inner.peek_byte_at(1) == Some(b'=') {
                    "+="
                } else {
                    "+"
                }
            } else if self.inner.peek_byte_at(1) == Some(b'=') {
                "-="
            } else {
                "-"
            };
            assert!(self.inner.try_advance(punct.len()), "expected sign token");
            return Ok(FlanToken {
                kind: FlanTokenKind::Punct(punct),
                pos: start,
                end: start + punct.len(),
            });
        }

        // Check Flan's punctuation set (excluding `+` and `-`, which if they
        // reached here are signed number literals).
        if let Some(punct) = self.match_non_sign_punctuation(b) {
            assert!(
                self.inner.try_advance(punct.len()),
                "expected punctuation token"
            );
            if punct == "#" {
                self.inner.mark_after_hash();
            }
            return Ok(FlanToken {
                kind: FlanTokenKind::Punct(punct),
                pos: start,
                end: start + punct.len(),
            });
        }

        // Delegate strings, symbols, words, numbers, and unexpected-character
        // errors to `flan_fval1`'s `Lexer`.
        let fval_tok = self.inner.scan_value_token(start, in_tag)?;
        let kind = match fval_tok.kind {
            TokenKind::End => FlanTokenKind::End,
            TokenKind::Punctuation(_) => unreachable!("punctuation matched above"),
            TokenKind::Word { is_identifier } => FlanTokenKind::Word { is_identifier },
            TokenKind::String(s) => FlanTokenKind::String(s),
            TokenKind::Symbol(s) => FlanTokenKind::Symbol(s),
            TokenKind::Number(n) => FlanTokenKind::Number(n),
            TokenKind::HexRun | TokenKind::Base64Run | TokenKind::TagRun => {
                unreachable!("digit-form token not produced by scan_value_token")
            }
        };
        Ok(FlanToken {
            kind,
            pos: fval_tok.pos,
            end: fval_tok.end,
        })
    }

    /// Scans a fallback token from `lexer` at `start` (used by `#0x[...]` and
    /// `#base64[...]` digit forms for any non-digit token, matching JS
    /// `BaseValueParser` passing `StatementTokenizer` as the digit tokenizer's
    /// fallback and punctuation tokenizer), carrying `last_ends_operand` across
    /// consecutive fallback calls within one digit form so a sign right after a
    /// string hash tag (`#0x["x" -1]`) is tokenized as `-`, while a sign in
    /// digit position (`#0x[01 -1]`) stays joined as `-1`.
    pub fn scan_digit_fallback(
        lexer: &mut Lexer<'_>,
        start: usize,
        after_operand: bool,
    ) -> Result<Token, SyntaxError> {
        let mut tmp = StatementLexer::new(lexer.src(), lexer.path());
        assert!(
            tmp.inner.try_set_pos(start),
            "invalid digit-fallback start {start}"
        );
        tmp.last_ends_operand = after_operand;
        let tok = tmp.scan_next_inner()?;
        assert!(
            lexer.try_set_pos(tmp.inner.pos()),
            "invalid digit-fallback end offset"
        );
        let kind = match tok.kind {
            FlanTokenKind::End => TokenKind::End,
            FlanTokenKind::Punct(p) if p.len() == 1 => TokenKind::Punctuation(p.as_bytes()[0]),
            FlanTokenKind::Punct(_) | FlanTokenKind::TemplateOpen | FlanTokenKind::DocComment => {
                TokenKind::Word {
                    is_identifier: false,
                }
            }
            FlanTokenKind::Word { is_identifier } => TokenKind::Word { is_identifier },
            FlanTokenKind::String(s) => TokenKind::String(s),
            FlanTokenKind::Symbol(s) => TokenKind::Symbol(s),
            FlanTokenKind::Number(n) => TokenKind::Number(n),
        };
        Ok(Token {
            kind,
            pos: tok.pos,
            end: tok.end,
        })
    }

    fn scan_template_opener(&mut self, start: usize) -> Result<FlanToken, SyntaxError> {
        let mut count = 0usize;
        while self.inner.peek_byte() == Some(b'`') {
            assert!(self.inner.try_advance(1), "expected backtick");
            count += 1;
        }
        let ticks_end = start + count;
        if count < 3 {
            return Ok(FlanToken {
                kind: FlanTokenKind::TemplateOpen,
                pos: start,
                end: ticks_end,
            });
        }
        let marker_at = self.inner.pos();
        let mut marker = 0usize;
        while self.inner.peek_byte() == Some(b'$') {
            assert!(self.inner.try_advance(1), "expected `$`");
            marker += 1;
        }
        if marker == 1 {
            return Err(SyntaxError::new(
                "A declared hole marker must be two or more `$`.",
                self.location_at(marker_at),
            ));
        }
        if !self.consume_line_break() {
            return if self.inner.peek_byte().is_none() {
                Err(SyntaxError::new(
                    "Unterminated template.",
                    self.location_at(self.inner.pos()),
                ))
            } else {
                Err(SyntaxError::expected(
                    "a line break after the opening backticks of a multi-line template",
                    self.location_at(self.inner.pos()),
                ))
            };
        }
        // Token text is just the backticks, matching `StatementTokenizer._impl_next`.
        Ok(FlanToken {
            kind: FlanTokenKind::TemplateOpen,
            pos: start,
            end: ticks_end,
        })
    }

    fn scan_doc_comment(&mut self, start: usize) -> Result<FlanToken, SyntaxError> {
        let mut count = 0usize;
        while self.inner.peek_byte() == Some(b'-') {
            assert!(self.inner.try_advance(1), "expected `-`");
            count += 1;
        }
        if !self.consume_line_break() {
            return if self.inner.peek_byte().is_none() {
                Err(SyntaxError::new(
                    "Unterminated doc comment.",
                    self.location_at(self.inner.pos()),
                ))
            } else {
                Err(SyntaxError::expected(
                    "a line break after the opening dashes of a doc comment",
                    self.location_at(self.inner.pos()),
                ))
            };
        }

        let content_start = self.inner.mark();
        let indentation = self.scan_doc_comment_to_closing(count);
        self.inner.reset(content_start);

        loop {
            let line_pos = self.inner.pos();
            let lead_start = self.inner.pos();
            while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                assert!(self.inner.try_advance(1), "expected doc-comment indent");
            }
            let leading = &self.src()[lead_start..self.inner.pos()];
            let lead_at = self.inner.pos();
            let mut has_dashes = false;

            if self.inner.peek_byte() == Some(b'-') {
                let mut dashes = 0usize;
                while self.inner.peek_byte() == Some(b'-') {
                    assert!(self.inner.try_advance(1), "expected doc-comment dash");
                    dashes += 1;
                }
                if dashes == count {
                    break;
                } else if dashes > count {
                    return Err(SyntaxError::new(
                        format!(
                            "Cannot begin a line of a doc comment with {dashes} dashes; the doc comment opens with {count}."
                        ),
                        self.location_at(lead_at),
                    ));
                }
                has_dashes = true;
            }

            if let Some(ref indent) = indentation
                && !leading.starts_with(indent.as_str())
            {
                let next_is_break =
                    !has_dashes && matches!(self.inner.peek_byte(), Some(b'\n' | b'\r'));
                if !next_is_break {
                    return Err(SyntaxError::new(
                        "A line of a doc comment must match the indentation of its closing dashes.",
                        self.location_at(line_pos),
                    ));
                }
            }

            // Scan rest of line, rejecting control chars other than `\t`.
            loop {
                match self.inner.peek_byte() {
                    Some(b'\n' | b'\r') => {
                        self.consume_line_break();
                        break;
                    }
                    None => {
                        return Err(SyntaxError::new(
                            "Unterminated doc comment.",
                            self.location_at(self.inner.pos()),
                        ));
                    }
                    Some(b) if b == b'\t' || (0x20..=0x7e).contains(&b) => {
                        assert!(self.inner.try_advance(1), "expected ASCII doc-comment byte");
                    }
                    Some(b) if b >= 0x80 => {
                        let _ = self.inner.advance_char();
                    }
                    Some(b) => {
                        return Err(SyntaxError::new(
                            format!(
                                "Cannot have control character `\\u{{{:x}}}` in a doc comment.",
                                b
                            ),
                            self.location_at(self.inner.pos()),
                        ));
                    }
                }
            }
        }

        Ok(FlanToken {
            kind: FlanTokenKind::DocComment,
            pos: start,
            end: self.inner.pos(),
        })
    }

    fn scan_doc_comment_to_closing(&mut self, count: usize) -> Option<String> {
        loop {
            let indent_start = self.inner.pos();
            while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                assert!(self.inner.try_advance(1), "expected doc-comment indent");
            }
            let indent_end = self.inner.pos();
            if self.inner.peek_byte() == Some(b'-') {
                let mut dashes = 0usize;
                while self.inner.peek_byte() == Some(b'-') {
                    assert!(self.inner.try_advance(1), "expected doc-comment dash");
                    dashes += 1;
                }
                if dashes >= count {
                    return (dashes == count)
                        .then(|| self.src()[indent_start..indent_end].to_string());
                }
            }
            while !matches!(self.inner.peek_byte(), None | Some(b'\n' | b'\r')) {
                let _ = self.inner.advance_char();
            }
            if !self.consume_line_break() {
                return None;
            }
        }
    }

    fn consume_line_break(&mut self) -> bool {
        match self.inner.peek_byte() {
            Some(b'\n') => {
                assert!(self.inner.try_advance(1), "expected LF");
                true
            }
            Some(b'\r') => {
                let step = if self.inner.peek_byte_at(1) == Some(b'\n') {
                    2
                } else {
                    1
                };
                assert!(self.inner.try_advance(step), "expected CR or CRLF");
                true
            }
            _ => false,
        }
    }

    /// Returns `true` if at `+` or `-` not directly before a digit, `infinity`,
    /// or `nan` (`StatementTokenizer.#isBareSign`).
    fn is_bare_sign(&self) -> bool {
        let Some(b) = self.inner.peek_byte() else {
            return false;
        };
        if b != b'+' && b != b'-' {
            return false;
        }
        match self.inner.peek_byte_at(1) {
            Some(b'i') => !self.is_word_at(1, "infinity"),
            Some(b'n') => !self.is_word_at(1, "nan"),
            Some(c) => !c.is_ascii_digit(),
            None => true,
        }
    }

    fn is_word_at(&self, offset: usize, word: &str) -> bool {
        let wb = word.as_bytes();
        for (i, &expected) in wb.iter().enumerate() {
            if self.inner.peek_byte_at(offset + i) != Some(expected) {
                return false;
            }
        }
        !self
            .inner
            .peek_byte_at(offset + wb.len())
            .is_some_and(is_word_byte)
    }

    /// Returns `true` if at `+` or `-` directly before a number that is
    /// nonetheless an operator because it follows an operand
    /// (`StatementTokenizer.#isOperatorSign`).
    fn is_operator_sign(&mut self, pos: usize) -> bool {
        let Some(b) = self.inner.peek_byte() else {
            return false;
        };
        if b != b'+' && b != b'-' {
            return false;
        }
        if self.last_sign_at == Some(pos) {
            return self.last_sign_is_operator;
        }
        let result = if self.last_end.is_some_and(|e| pos < e) {
            self.operator_signs.contains(&pos)
        } else {
            self.last_ends_operand
        };
        if result {
            self.operator_signs.insert(pos);
        }
        self.last_sign_at = Some(pos);
        self.last_sign_is_operator = result;
        result
    }

    /// Matches Flan punctuation longest-first, excluding `+`/`-` (handled above).
    fn match_non_sign_punctuation(&self, first: u8) -> Option<&'static str> {
        let rest = &self.src().as_bytes()[self.pos()..];
        match_non_sign_punctuation_bytes(rest, first)
    }
}

fn match_non_sign_punctuation_bytes(rest: &[u8], first: u8) -> Option<&'static str> {
    match first {
        b'[' => Some("["),
        b']' => Some("]"),
        b'{' => Some("{"),
        b'}' => Some("}"),
        b'(' => Some("("),
        b')' => Some(")"),
        b',' => Some(","),
        b';' => Some(";"),
        b'#' => Some("#"),
        b'~' => Some("~"),
        b':' => {
            for cand in [
                ":<=>:", ":==:", ":!=:", ":<=:", ":>=:", ":<:", ":>:", "::", ":",
            ] {
                if rest.starts_with(cand.as_bytes()) {
                    return Some(cand);
                }
            }
            None
        }
        b'.' => {
            for cand in ["...", "..!", "..", "."] {
                if rest.starts_with(cand.as_bytes()) {
                    return Some(cand);
                }
            }
            None
        }
        b'*' => {
            for cand in ["**=", "**", "*=", "*"] {
                if rest.starts_with(cand.as_bytes()) {
                    return Some(cand);
                }
            }
            None
        }
        b'?' => Some(if rest.starts_with(b"??") { "??" } else { "?" }),
        b'&' => {
            if rest.starts_with(b"&&") {
                Some("&&")
            } else if rest.starts_with(b"&=") {
                Some("&=")
            } else {
                Some("&")
            }
        }
        b'|' => {
            if rest.starts_with(b"||") {
                Some("||")
            } else if rest.starts_with(b"|=") {
                Some("|=")
            } else {
                Some("|")
            }
        }
        b'=' => {
            if rest.starts_with(b"==") {
                Some("==")
            } else if rest.starts_with(b"=>") {
                Some("=>")
            } else {
                Some("=")
            }
        }
        b'!' => Some(if rest.starts_with(b"!=") { "!=" } else { "!" }),
        b'<' => {
            if rest.starts_with(b"<=>") {
                Some("<=>")
            } else if rest.starts_with(b"<<=") {
                Some("<<=")
            } else if rest.starts_with(b"<<") {
                Some("<<")
            } else if rest.starts_with(b"<=") {
                Some("<=")
            } else {
                Some("<")
            }
        }
        b'>' => {
            if rest.starts_with(b">>=") {
                Some(">>=")
            } else if rest.starts_with(b">>") {
                Some(">>")
            } else if rest.starts_with(b">=") {
                Some(">=")
            } else {
                Some(">")
            }
        }
        b'^' => Some(if rest.starts_with(b"^=") { "^=" } else { "^" }),
        b'/' => Some(if rest.starts_with(b"/=") { "/=" } else { "/" }),
        b'%' => Some(if rest.starts_with(b"%=") { "%=" } else { "%" }),
        _ => None,
    }
}

/// Returns `true` if `token` ends an operand (`StatementTokenizer.#endsOperand`).
fn ends_operand(token: &FlanToken) -> bool {
    matches!(
        token.kind,
        FlanTokenKind::Number(_)
            | FlanTokenKind::String(_)
            | FlanTokenKind::Symbol(_)
            | FlanTokenKind::Word { .. }
            | FlanTokenKind::Punct(")" | "]" | "}")
    )
}

#[cfg(test)]
mod tests {
    use super::{FlanTokenKind, StatementLexer};

    #[test]
    fn suspend_and_unsuspend_line_mode_preserves_state() {
        let mut lex = StatementLexer::new("a\nb\nc", None);
        lex.end_at_line_breaks();
        assert!(lex.next_token().unwrap().is_word(lex.src(), "a"));
        // Line mode is on: newline produces End.
        assert_eq!(lex.peek_token().unwrap().kind, FlanTokenKind::End);

        // Suspend line mode: newline is skipped and `b` is scanned.
        let saved = lex.suspend_line_mode();
        assert!(lex.next_token().unwrap().is_word(lex.src(), "b"));

        // Unsuspend line mode: newline before `c` produces End again.
        lex.unsuspend_line_mode(saved);
        assert_eq!(lex.peek_token().unwrap().kind, FlanTokenKind::End);
    }
}
