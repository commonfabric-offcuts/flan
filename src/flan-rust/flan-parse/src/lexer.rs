//! Streaming Flan statement lexer, based on the JS reference's
//! `StatementTokenizer` and `LineEndTokenizer`, wrapping
//! [`flan_fval1::lexer::Lexer`].

use std::collections::HashSet;

use flan_fval1::SyntaxError;
use flan_fval1::SyntaxLocation;
use flan_fval1::internal::{Lexer, LexerMark, NumberValue, Token, TokenKind, is_word_byte};
use flan_util::{Wtf8Buf, Wtf8String};

/// Opening delimiter metadata of a template literal (`TemplateTokenizer.readOpener`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TemplateOpener {
    /// Number of opening backticks (`1`, `2`, or `>= 3`).
    pub count: usize,
    /// Declared `$` hole marker length (`0` for default `$`).
    pub marker: usize,
    /// Whether this is a multi-line template (`count >= 3`).
    pub multi_line: bool,
    /// Whether this is an empty single-line template (`` `` ``).
    pub empty: bool,
}

/// Reading state for a template literal (`TemplateTokenizer.stateOf`).
#[derive(Clone, Debug)]
pub struct TemplateState {
    /// Opener metadata.
    pub opener: TemplateOpener,
    /// Whether the next character starts a line (for multi-line templates).
    pub at_line_start: bool,
    /// Byte offsets where each content line starts (for indentation errors).
    pub line_starts: Vec<usize>,
}

impl TemplateState {
    /// Creates initial template state from an opener.
    pub fn new(opener: TemplateOpener) -> Self {
        Self {
            opener,
            at_line_start: opener.multi_line,
            line_starts: Vec::new(),
        }
    }
}

/// Start of an interpolation hole inside a template.
#[derive(Clone, Debug)]
pub struct TemplateHoleStart {
    /// Optional directive identifier before `{`.
    pub name: Option<Wtf8String>,
    /// Byte offset where the `$` hole marker starts.
    pub start: usize,
}

/// Closing delimiter info of a template literal.
#[derive(Clone, Debug)]
pub struct TemplateClose {
    /// Whether a multi-line closing line began with `-`.
    pub dash: bool,
    /// Leading spaces/tabs before the closing `-` or backticks.
    pub indentation: String,
    /// Byte offset of the closing `-` or backticks.
    pub at: usize,
}

/// One scanned piece of a template literal (`TemplateTokenizer.readPiece`).
#[derive(Clone, Debug)]
pub struct TemplatePiece {
    /// Raw literal text before the hole or close.
    pub text: String,
    /// Hole opener, if a hole ended this piece.
    pub hole: Option<TemplateHoleStart>,
    /// Closing delimiter, if the template ended.
    pub close: Option<TemplateClose>,
}

/// Error returned by [`cook_string_escapes`], matching `StringEscapes.cook()`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CookEscapeError {
    /// Unknown character after `\`.
    InvalidEscape(String),
    /// Missing `{` after `\u`.
    MissingBrace,
    /// Malformed `\u{...}` body.
    InvalidUnicode,
    /// Code point > `0x10ffff` in `\u{...}`.
    CodePointOutOfRange(String),
    /// Trailing `\` at the end of the text.
    TrailingBackslash,
}

impl CookEscapeError {
    /// Formats this error as a syntax-error message (for template parsing).
    pub fn syntax_message(&self) -> String {
        match self {
            Self::MissingBrace => "Expected `{` after `\\u`.".to_string(),
            Self::InvalidUnicode => "Invalid `\\u{...}` escape.".to_string(),
            Self::CodePointOutOfRange(hex) => format!("Code point out of range: `\\u{{{hex}}}`."),
            Self::InvalidEscape(ch) => {
                format!("Invalid escape: `\\{}`.", flan_util::visible_of(ch))
            }
            Self::TrailingBackslash => "A `\\` ends it.".to_string(),
        }
    }
}

/// Cooks raw template piece text by Flan string backslash escapes, matching
/// JS `StringEscapes.cook()`.
pub fn cook_string_escapes(text: &Wtf8String) -> Result<Wtf8String, CookEscapeError> {
    let cps: Vec<u32> = text.code_points().collect();
    if !cps.contains(&(b'\\' as u32)) {
        return Ok(text.clone());
    }
    let mut out = Wtf8Buf::with_capacity(text.byte_len());
    let mut i = 0usize;
    while i < cps.len() {
        let cp = cps[i];
        if cp != b'\\' as u32 {
            let _ = out.push_code_point(cp);
            i += 1;
            continue;
        }
        let Some(&next) = cps.get(i + 1) else {
            return Err(CookEscapeError::TrailingBackslash);
        };
        match next {
            0x0a => {
                // `\<LF>` joins lines.
                i += 2;
            }
            0x5c => {
                out.push_char('\\');
                i += 2;
            }
            0x22 => {
                out.push_char('"');
                i += 2;
            }
            0x6e => {
                out.push_char('\n');
                i += 2;
            }
            0x74 => {
                out.push_char('\t');
                i += 2;
            }
            0x72 => {
                out.push_char('\r');
                i += 2;
            }
            0x65 => {
                out.push_char('\x1b');
                i += 2;
            }
            0x75 => {
                if cps.get(i + 2) != Some(&(b'{' as u32)) {
                    return Err(CookEscapeError::MissingBrace);
                }
                // Syntax of whole `\u{...}` checked before code-point ranges.
                let mut j = i + 3;
                let mut hex_runs: Vec<String> = Vec::new();
                loop {
                    let run_start = j;
                    while j < cps.len() && cps[j] <= 0x7f && (cps[j] as u8).is_ascii_hexdigit() {
                        j += 1;
                    }
                    if j == run_start {
                        return Err(CookEscapeError::InvalidUnicode);
                    }
                    let hex: String = cps[run_start..j]
                        .iter()
                        .map(|&c| (c as u8) as char)
                        .collect();
                    hex_runs.push(hex);
                    if cps.get(j) == Some(&(b'}' as u32)) {
                        j += 1;
                        break;
                    }
                    // Expect ` *, *`
                    let mut saw_comma = false;
                    while cps.get(j) == Some(&(b' ' as u32)) {
                        j += 1;
                    }
                    if cps.get(j) == Some(&(b',' as u32)) {
                        saw_comma = true;
                        j += 1;
                    }
                    while cps.get(j) == Some(&(b' ' as u32)) {
                        j += 1;
                    }
                    if !saw_comma {
                        return Err(CookEscapeError::InvalidUnicode);
                    }
                }
                for hex in hex_runs {
                    let val = u32::from_str_radix(&hex, 16)
                        .ok()
                        .filter(|&v| v <= 0x10_ffff);
                    let Some(code_point) = val else {
                        return Err(CookEscapeError::CodePointOutOfRange(hex));
                    };
                    let _ = out.push_code_point(code_point);
                }
                i = j;
            }
            other => {
                let mut s = Wtf8Buf::new();
                let _ = s.push_code_point(other);
                return Err(CookEscapeError::InvalidEscape(flan_util::visible_of_wtf8(
                    &s.into_string(),
                )));
            }
        }
    }
    Ok(out.into_string())
}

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
    /// Opening backtick(s) of a template literal.
    TemplateOpen(TemplateOpener),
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

    /// Rewinds the byte offset to `pos` (mirroring `CharStream.resetToken`).
    #[inline]
    pub fn set_pos(&mut self, pos: usize) {
        self.inner.set_pos(pos);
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

    /// Restores the cursor position and tag-place state from `mark`.
    #[inline]
    pub fn reset(&mut self, mark: StatementMark) {
        self.inner.reset(mark.inner);
        self.last_token_end = mark.last_token_end;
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
    #[inline]
    pub fn suspend_line_mode(&mut self) -> LineModeState {
        let state = self.save_line_mode();
        self.line_mode = false;
        self.line_mode_opener = None;
        state
    }

    /// Restores suspended line mode (`LanguageValueParser._prot_unsuspendLineMode`).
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
        let saved_pos = self.inner.pos();
        let saved_last_token_end = self.last_token_end;
        let saved_last_ends_operand = self.last_ends_operand;
        let saved_last_end = self.last_end;
        let tok = self.next_token()?;
        self.inner.set_pos(saved_pos);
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

        // Template opener (backtick): `TemplateTokenizer.readOpener`.
        if b == b'`' {
            self.inner.set_after_tag_open(false);
            return self.scan_template_opener(start);
        }

        // Doc comment (`---`): `DocCommentTokenizer.readDocComment`.
        if b == b'-' && self.inner.starts_with("---") {
            self.inner.set_after_tag_open(false);
            return self.scan_doc_comment(start);
        }

        // Bare sign or operator sign (`+`, `+=`, `-`, `-=`): bypasses FVAL1
        // number scanning and clears tag-place state, matching
        // `ValueTokenizer.next` / `StatementTokenizer._impl_next`.
        if self.is_bare_sign() || self.is_operator_sign(start) {
            self.inner.set_after_tag_open(false);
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
            self.inner.advance(punct.len());
            return Ok(FlanToken {
                kind: FlanTokenKind::Punct(punct),
                pos: start,
                end: start + punct.len(),
            });
        }

        // Prepare tag-place state just like `ValueTokenizer._impl_next`.
        let in_tag = self.inner.prepare_tag_position(start);

        // Check Flan's punctuation set (excluding `+` and `-`, which if they
        // reached here are signed number literals).
        if let Some(punct) = self.match_non_sign_punctuation(b) {
            self.inner.advance(punct.len());
            self.inner.set_after_tag_open(punct == "#");
            return Ok(FlanToken {
                kind: FlanTokenKind::Punct(punct),
                pos: start,
                end: start + punct.len(),
            });
        }

        // Delegate strings, symbols, words, numbers, and unexpected-character
        // errors to `flan_fval1`'s `Lexer`, clearing `after_tag_open` so tag
        // place does not leak to the following token.
        self.inner.set_after_tag_open(false);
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
        tmp.inner.set_pos(start);
        tmp.last_ends_operand = after_operand;
        let tok = tmp.scan_next_inner()?;
        lexer.set_pos(tmp.inner.pos());
        let kind = match tok.kind {
            FlanTokenKind::End => TokenKind::End,
            FlanTokenKind::Punct(p) if p.len() == 1 => TokenKind::Punctuation(p.as_bytes()[0]),
            FlanTokenKind::Punct(_)
            | FlanTokenKind::TemplateOpen(_)
            | FlanTokenKind::DocComment => TokenKind::Word {
                is_identifier: false,
            },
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
            self.inner.advance(1);
            count += 1;
        }
        let ticks_end = start + count;
        if count < 3 {
            return Ok(FlanToken {
                kind: FlanTokenKind::TemplateOpen(TemplateOpener {
                    count,
                    marker: 0,
                    multi_line: false,
                    empty: count == 2,
                }),
                pos: start,
                end: ticks_end,
            });
        }
        let marker_at = self.inner.pos();
        let mut marker = 0usize;
        while self.inner.peek_byte() == Some(b'$') {
            self.inner.advance(1);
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
            kind: FlanTokenKind::TemplateOpen(TemplateOpener {
                count,
                marker,
                multi_line: true,
                empty: false,
            }),
            pos: start,
            end: ticks_end,
        })
    }

    /// Reads one literal piece of a template literal (`TemplateTokenizer.readPiece`).
    pub fn read_template_piece(
        &mut self,
        state: &mut TemplateState,
    ) -> Result<TemplatePiece, SyntaxError> {
        if state.opener.multi_line {
            self.read_multi_line_template_piece(state)
        } else {
            self.read_single_line_template_piece(state)
        }
    }

    fn read_single_line_template_piece(
        &mut self,
        state: &TemplateState,
    ) -> Result<TemplatePiece, SyntaxError> {
        let mut text = String::new();
        loop {
            let run_start = self.inner.pos();
            while let Some(b) = self.inner.peek_byte() {
                if b == b'`' || b == b'$' || b == b'\\' || b == b'\n' || b == b'\r' {
                    break;
                }
                if b < 0x20 && b != b'\t' || b == 0x7f {
                    break;
                }
                self.inner.advance(1);
            }
            text.push_str(&self.src()[run_start..self.inner.pos()]);

            match self.inner.peek_byte() {
                Some(b'`') => {
                    self.inner.advance(1);
                    return Ok(TemplatePiece {
                        text,
                        hole: None,
                        close: Some(TemplateClose {
                            dash: false,
                            indentation: String::new(),
                            at: 0,
                        }),
                    });
                }
                Some(b'$') => {
                    let (lit, hole) = self.scan_template_dollars(state);
                    text.push_str(&lit);
                    if let Some(hole) = hole {
                        return Ok(TemplatePiece {
                            text,
                            hole: Some(hole),
                            close: None,
                        });
                    }
                }
                Some(b'\\') => {
                    let esc = self.scan_template_escape(false)?;
                    text.push_str(&esc);
                }
                None | Some(b'\n' | b'\r') => {
                    return Err(SyntaxError::new(
                        "Unterminated template.",
                        self.location_at(self.inner.pos()),
                    ));
                }
                Some(b) => {
                    return Err(SyntaxError::new(
                        format!(
                            "Control character `\\u{{{:x}}}` cannot appear in a template.",
                            b
                        ),
                        self.location_at(self.inner.pos()),
                    ));
                }
            }
        }
    }

    fn read_multi_line_template_piece(
        &mut self,
        state: &mut TemplateState,
    ) -> Result<TemplatePiece, SyntaxError> {
        let count = state.opener.count;
        let mut text = String::new();
        loop {
            if state.at_line_start {
                let line_start = self.inner.pos();
                let lead_start = self.inner.pos();
                while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                    self.inner.advance(1);
                }
                let leading = self.src()[lead_start..self.inner.pos()].to_string();
                let lead_at = self.inner.pos();
                let has_dash = self.inner.peek_byte() == Some(b'-')
                    && self.inner.peek_byte_at(1) == Some(b'`');
                let mut lead = leading.clone();

                if has_dash || self.inner.peek_byte() == Some(b'`') {
                    if has_dash {
                        self.inner.advance(1);
                    }
                    let ticks_start = self.inner.pos();
                    while self.inner.peek_byte() == Some(b'`') {
                        self.inner.advance(1);
                    }
                    let ticks_len = self.inner.pos() - ticks_start;
                    if ticks_len == count {
                        return Ok(TemplatePiece {
                            text,
                            hole: None,
                            close: Some(TemplateClose {
                                dash: has_dash,
                                indentation: leading,
                                at: lead_at,
                            }),
                        });
                    } else if ticks_len > count {
                        let begins = if has_dash {
                            format!("`-` and {ticks_len} backticks")
                        } else {
                            format!("{ticks_len} backticks")
                        };
                        return Err(SyntaxError::new(
                            format!(
                                "Cannot begin a line of a multi-line template with {begins}; the template opens with {count}."
                            ),
                            self.location_at(lead_at),
                        ));
                    }
                    if has_dash {
                        lead.push('-');
                    }
                    lead.push_str(&self.src()[ticks_start..self.inner.pos()]);
                }
                state.line_starts.push(line_start);
                state.at_line_start = false;
                text.push_str(&lead);
            }

            let run_start = self.inner.pos();
            while let Some(b) = self.inner.peek_byte() {
                if b == b'$' || b == b'\\' || b == b'\n' || b == b'\r' {
                    break;
                }
                if b < 0x20 && b != b'\t' || b == 0x7f {
                    break;
                }
                self.inner.advance(1);
            }
            text.push_str(&self.src()[run_start..self.inner.pos()]);

            match self.inner.peek_byte() {
                Some(b'$') => {
                    let (lit, hole) = self.scan_template_dollars(state);
                    text.push_str(&lit);
                    if let Some(hole) = hole {
                        return Ok(TemplatePiece {
                            text,
                            hole: Some(hole),
                            close: None,
                        });
                    }
                }
                Some(b'\\') => {
                    let esc = self.scan_template_escape(true)?;
                    text.push_str(&esc);
                }
                Some(b'\n' | b'\r') => {
                    self.consume_line_break();
                    text.push('\n');
                    state.at_line_start = true;
                }
                None => {
                    return Err(SyntaxError::new(
                        "Unterminated template.",
                        self.location_at(self.inner.pos()),
                    ));
                }
                Some(b) => {
                    return Err(SyntaxError::new(
                        format!(
                            "Control character `\\u{{{:x}}}` cannot appear in a template.",
                            b
                        ),
                        self.location_at(self.inner.pos()),
                    ));
                }
            }
        }
    }

    fn scan_template_dollars(
        &mut self,
        state: &TemplateState,
    ) -> (String, Option<TemplateHoleStart>) {
        let marker = state.opener.marker;
        if marker == 0 {
            let start = self.inner.pos();
            if matches!(self.inner.peek_byte_at(1), Some(b'$' | b'`')) {
                let ch = self.inner.peek_byte_at(1).unwrap() as char;
                self.inner.advance(2);
                return (ch.to_string(), None);
            }
            self.inner.advance(1);
            if let Some(name) = self.scan_template_hole_opener() {
                return (String::new(), Some(TemplateHoleStart { name, start }));
            }
            return ("$".to_string(), None);
        }

        let run_start = self.inner.pos();
        while self.inner.peek_byte() == Some(b'$') {
            self.inner.advance(1);
        }
        let after = self.inner.pos();
        let run_len = after - run_start;
        if run_len >= marker && self.inner.peek_byte() == Some(b'`') {
            self.inner.advance(1);
            let mut lit = self.src()[run_start + marker..after].to_string();
            lit.push('`');
            return (lit, None);
        } else if run_len >= marker
            && let Some(name) = self.scan_template_hole_opener()
        {
            return (
                self.src()[run_start + marker..after].to_string(),
                Some(TemplateHoleStart {
                    name,
                    start: after - marker,
                }),
            );
        }
        (self.src()[run_start..after].to_string(), None)
    }

    fn scan_template_hole_opener(&mut self) -> Option<Option<Wtf8String>> {
        let b = self.inner.peek_byte()?;
        if b == b'{' {
            self.inner.advance(1);
            return Some(None);
        }
        if !(b.is_ascii_alphabetic() || b == b'_') {
            return None;
        }
        let saved = self.inner.pos();
        let start = saved;
        while let Some(c) = self.inner.peek_byte() {
            if c.is_ascii_alphanumeric() || c == b'_' {
                self.inner.advance(1);
            } else {
                break;
            }
        }
        if self.inner.peek_byte() == Some(b'{') {
            let name = Wtf8String::from(&self.src()[start..self.inner.pos()]);
            self.inner.advance(1);
            return Some(Some(name));
        }
        self.inner.set_pos(saved);
        None
    }

    fn scan_template_escape(&mut self, multi_line: bool) -> Result<String, SyntaxError> {
        let pos = self.inner.pos();
        let next = self.inner.peek_byte_at(1);
        if matches!(next, None | Some(b'\n' | b'\r')) {
            self.inner.advance(1);
            if !multi_line || next.is_none() {
                return Err(SyntaxError::new(
                    "Unterminated template.",
                    self.location_at(self.inner.pos()),
                ));
            }
            return Ok("\\".to_string());
        }

        // Advance past `\` and the full UTF-8 character after it.
        self.inner.advance(1);
        let ch_start = self.inner.pos();
        let ch = self.src()[ch_start..]
            .chars()
            .next()
            .expect("non-empty after backslash");
        self.inner.advance(ch.len_utf8());
        let mut text = format!("\\{ch}");

        if ch == 'u' && self.inner.peek_byte() == Some(b'{') {
            self.inner.advance(1);
            text.push('{');
            let body_start = self.inner.pos();
            while let Some(b) = self.inner.peek_byte() {
                if b.is_ascii_hexdigit() || b == b',' || b == b' ' {
                    self.inner.advance(1);
                } else {
                    break;
                }
            }
            text.push_str(&self.src()[body_start..self.inner.pos()]);
            if self.inner.peek_byte() == Some(b'}') {
                self.inner.advance(1);
                text.push('}');
            }
        }

        if let Err(err) = cook_string_escapes(&Wtf8String::from(text.as_str())) {
            return Err(SyntaxError::new(
                err.syntax_message(),
                self.location_at(pos),
            ));
        }

        Ok(text)
    }

    /// Strips indentation and optional trailing newline on a multi-line template
    /// (`TemplateTokenizer.finishMultiLine`).
    pub fn finish_multi_line_template(
        &self,
        pieces: &mut [String],
        state: &TemplateState,
        close: &TemplateClose,
    ) -> Result<(), SyntaxError> {
        let indentation = close.indentation.as_str();
        let mut line_index = 0usize;

        for (p, piece) in pieces.iter_mut().enumerate() {
            let mut segments: Vec<String> = piece.split('\n').map(str::to_string).collect();
            let seg_len = segments.len();
            let mut changed = false;

            for (s, seg) in segments.iter_mut().enumerate() {
                if (s == 0 && p != 0) || line_index >= state.line_starts.len() {
                    continue;
                }
                if seg.starts_with(indentation) {
                    if !indentation.is_empty() {
                        *seg = seg[indentation.len()..].to_string();
                        changed = true;
                    }
                } else if s != seg_len - 1 && seg.bytes().all(|b| b == b' ' || b == b'\t') {
                    seg.clear();
                    changed = true;
                } else {
                    return Err(SyntaxError::new(
                        "Cannot begin a line of a multi-line template without the indentation of its closing backticks.",
                        self.location_at(state.line_starts[line_index]),
                    ));
                }
                line_index += 1;
            }

            if changed {
                *piece = segments.join("\n");
            }
        }

        if close.dash {
            if state.line_starts.is_empty() {
                return Err(SyntaxError::new(
                    "Cannot use `-` to end a multi-line template with no lines.",
                    self.location_at(close.at),
                ));
            }
            if let Some(last) = pieces.last_mut() {
                // Check trailing `\+\n$` (even number of chars means odd number of backslashes).
                if let Some(without_nl) = last.strip_suffix('\n') {
                    let bs_count = without_nl.bytes().rev().take_while(|&b| b == b'\\').count();
                    if bs_count > 0 && bs_count % 2 == 1 {
                        return Err(SyntaxError::new(
                            "Cannot use `-` to end a multi-line template whose last line ends with `\\`.",
                            self.location_at(close.at),
                        ));
                    }
                }
                last.pop();
            }
        }

        Ok(())
    }

    fn scan_doc_comment(&mut self, start: usize) -> Result<FlanToken, SyntaxError> {
        let mut count = 0usize;
        while self.inner.peek_byte() == Some(b'-') {
            self.inner.advance(1);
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

        let content_start = self.inner.pos();
        let indentation = self.scan_doc_comment_to_closing(count);
        self.inner.set_pos(content_start);

        loop {
            let line_pos = self.inner.pos();
            let lead_start = self.inner.pos();
            while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                self.inner.advance(1);
            }
            let leading = &self.src()[lead_start..self.inner.pos()];
            let lead_at = self.inner.pos();
            let mut has_dashes = false;

            if self.inner.peek_byte() == Some(b'-') {
                let mut dashes = 0usize;
                while self.inner.peek_byte() == Some(b'-') {
                    self.inner.advance(1);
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
                    Some(b) if b == b'\t' || (0x20..=0x7e).contains(&b) || b >= 0x80 => {
                        self.inner.advance(1);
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
                self.inner.advance(1);
            }
            let indent_end = self.inner.pos();
            if self.inner.peek_byte() == Some(b'-') {
                let mut dashes = 0usize;
                while self.inner.peek_byte() == Some(b'-') {
                    self.inner.advance(1);
                    dashes += 1;
                }
                if dashes >= count {
                    return (dashes == count)
                        .then(|| self.src()[indent_start..indent_end].to_string());
                }
            }
            while !matches!(self.inner.peek_byte(), None | Some(b'\n' | b'\r')) {
                self.inner.advance(1);
            }
            if !self.consume_line_break() {
                return None;
            }
        }
    }

    fn consume_line_break(&mut self) -> bool {
        match self.inner.peek_byte() {
            Some(b'\n') => {
                self.inner.advance(1);
                true
            }
            Some(b'\r') => {
                let step = if self.inner.peek_byte_at(1) == Some(b'\n') {
                    2
                } else {
                    1
                };
                self.inner.advance(step);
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
