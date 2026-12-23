//! Streaming Flan statement lexer, based on the JS reference's
//! `StatementTokenizer` and `LineEndTokenizer`, wrapping
//! [`flan_fval1::lexer::Lexer`].

use std::collections::HashSet;

use flan_fval1::SyntaxError;
use flan_fval1::SyntaxLocation;
use flan_fval1::internal::{Lexer, LexerMark, NumberValue, Token, TokenKind, is_word_byte};
use flan_util::{
    EscapeErrorKind, Wtf8Buf, Wtf8String, cook_string_escapes, decode_wtf8_next, visible_of,
    visible_of_wtf8,
};

/// Metadata produced by scanning a template literal's opening delimiter
/// (`TemplateTokenizer.readOpener`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TemplateOpener {
    /// Number of opening backticks (`1`, `2`, or `>= 3`).
    pub count: usize,
    /// Declared hole marker length (`0` for the default `$`, or `>= 2` for
    /// multi-line templates with an explicit `$$+` marker).
    pub marker: usize,
    /// Whether this is a multi-line template (`count >= 3`).
    pub multi_line: bool,
    /// Whether this token is a complete empty single-line template (`` `` ``).
    pub empty: bool,
}

/// Incremental state while scanning a template's pieces (`TemplateState`).
#[derive(Clone, Debug)]
pub struct TemplateState {
    /// Opener metadata.
    pub opener: TemplateOpener,
    /// For multi-line templates, whether the cursor is at the start of a line.
    pub at_line_start: bool,
    /// Starting byte offsets of content lines in a multi-line template.
    pub line_starts: Vec<usize>,
}

impl TemplateState {
    /// Creates initial template scanning state from `opener`.
    pub fn new(opener: TemplateOpener) -> Self {
        Self {
            opener,
            at_line_start: opener.multi_line,
            line_starts: Vec::new(),
        }
    }
}

/// Start of an interpolation hole inside a template literal.
#[derive(Clone, Debug)]
pub struct TemplateHoleStart {
    /// Optional directive identifier (`None` for `${...}`, `Some(dir)` for `$dir{...}`).
    pub name: Option<String>,
    /// Starting byte offset of the hole marker (`$`).
    pub start: usize,
}

/// Closing delimiter details of a template literal.
#[derive(Clone, Debug)]
pub struct TemplateClose {
    /// Whether the closing line began with `-` (strip trailing newline).
    pub dash: bool,
    /// Leading spaces/tabs on the closing line (stripped from content lines).
    pub indentation: String,
    /// Byte offset of the closing `-` or backticks.
    pub at: usize,
}

/// One scanned raw literal stretch of a template (`TemplatePiece`).
#[derive(Clone, Debug)]
pub struct TemplatePiece {
    /// Raw text before the hole or close (`$`-escapes resolved, `\`-escapes raw).
    pub text: Wtf8String,
    /// If ended by a hole, its directive name and marker start offset.
    pub hole: Option<TemplateHoleStart>,
    /// If ended by the template close, its closing metadata.
    pub close: Option<TemplateClose>,
}

fn push_raw_wtf8(buf: &mut Wtf8Buf, bytes: &[u8]) {
    if let Ok(s) = std::str::from_utf8(bytes) {
        buf.push_str(s);
        return;
    }
    let mut pos = 0usize;
    while let Some((cp, next)) = decode_wtf8_next(bytes, pos) {
        buf.push_code_point(cp)
            .expect("valid WTF-8 code point in source");
        pos = next;
    }
}

/// Decoded doc comment (`--- ... ---`) and gap metadata for attachment checks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocCommentData {
    /// Stripped content lines, each terminated by `\n`.
    pub text: String,
    /// Starting byte offset in source for each line of `text`.
    pub line_starts: Vec<usize>,
    /// Whether two or more line breaks lie between the closing dashes and the
    /// next token.
    pub blank_line_after: bool,
    /// Whether a `//` or `/*` comment is the first non-whitespace after the
    /// closing dashes.
    pub comment_after: bool,
    /// Whether the input ends right after the whitespace following the closing
    /// dashes.
    pub end_after: bool,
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
    /// Opening backtick(s) of a template literal (`TemplateOpener`).
    TemplateOpen(TemplateOpener),
    /// A doc comment (`--- ... ---`).
    DocComment(Box<DocCommentData>),
    /// Text which is no token, met in looking ahead (see
    /// [`StatementLexer::peek_token`]), with its syntax error.
    Malformed(Box<SyntaxError>),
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
        Self::with_origin(src, path, flan_fval1::StreamOrigin::default())
    }

    /// Creates a new statement lexer over `src` with optional `path` and a
    /// starting [`flan_fval1::StreamOrigin`].
    pub fn with_origin(
        src: &'a str,
        path: Option<&'a str>,
        origin: flan_fval1::StreamOrigin,
    ) -> Self {
        Self::from_inner(Lexer::new_with_origin(src, path, origin))
    }

    /// Creates a new statement lexer over WTF-8 `raw` bytes paired with an
    /// equal-length UTF-8 `lossy_src`.
    pub fn with_wtf8_and_origin(
        raw: &'a Wtf8String,
        lossy_src: &'a str,
        path: Option<&'a str>,
        origin: flan_fval1::StreamOrigin,
    ) -> Self {
        Self::from_inner(Lexer::new_wtf8_with_lossy(
            raw.as_bytes(),
            lossy_src,
            path,
            origin,
        ))
    }

    fn from_inner(inner: Lexer<'a>) -> Self {
        Self {
            inner,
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

    /// Saves line-mode state and notes that a delimiter opened at the cursor
    /// (`LanguageValueParser._prot_suspendLineMode` /
    /// `StatementTokenizer.markDelimiterStart`): turns line mode off and marks
    /// no preceding operand, so a sign first inside a template hole begins a
    /// number rather than acting as an operator.
    #[inline]
    pub fn suspend_line_mode(&mut self) -> LineModeState {
        let state = self.save_line_mode();
        self.line_mode = false;
        self.line_mode_opener = None;
        self.last_ends_operand = false;
        self.last_end = Some(self.inner.pos());
        state
    }

    /// Forgets what a lookahead noted about signs ahead, after rewinding: no
    /// operand precedes the rewound position, and any sign cached ahead is
    /// discarded so a line break before it can end a statement now
    /// (`StatementTokenizer.forgetAhead`).
    #[inline]
    pub fn forget_ahead(&mut self) {
        self.last_ends_operand = false;
        self.last_end = Some(self.inner.pos());
        self.last_sign_at = None;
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

    /// Peeks the next token without consuming it (`BaseTokenizer.peek()`). Where
    /// the text there is no well-formed token, the result is a `Malformed` one,
    /// whose error [`Self::next_token`] gives: so a parser which looks ahead
    /// first reports what is wrong with what it has read, if anything is.
    pub fn peek_token(&mut self) -> FlanToken {
        let saved_mark = self.inner.mark();
        let saved_last_token_end = self.last_token_end;
        let result = self.next_token();
        self.inner.reset(saved_mark);
        let tok = result.unwrap_or_else(|error| {
            // Where the token starts, or for a comment which does not end, the
            // end of the text: in any case not right after what is before it.
            let start = match self.inner.skip_whitespace() {
                Ok(_) => self.inner.pos(),
                Err(_) => self.inner.src().len(),
            };
            self.inner.reset(saved_mark);
            FlanToken {
                kind: FlanTokenKind::Malformed(Box::new(error)),
                pos: start,
                end: start,
            }
        });
        self.last_token_end = saved_last_token_end;
        tok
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
        let fval_tok = self.inner.scan_value_token(in_tag)?;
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
            FlanTokenKind::DocComment(_) => {
                return Err(SyntaxError::new(
                    "Unexpected doc comment; a doc comment documents a file, a `const`, `let`, function, or class statement, or a class's member.",
                    lexer.location_at(tok.pos),
                ));
            }
            FlanTokenKind::Punct(p) if p.len() == 1 => TokenKind::Punctuation(p.as_bytes()[0]),
            FlanTokenKind::Punct(_)
            | FlanTokenKind::TemplateOpen(_)
            | FlanTokenKind::Malformed(_) => TokenKind::Word {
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
            assert!(self.inner.try_advance(1), "expected backtick");
            count += 1;
        }
        let ticks_end = start + count;
        if count < 3 {
            let opener = TemplateOpener {
                count,
                marker: 0,
                multi_line: false,
                empty: count == 2,
            };
            return Ok(FlanToken {
                kind: FlanTokenKind::TemplateOpen(opener),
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
        let opener = TemplateOpener {
            count,
            marker,
            multi_line: true,
            empty: false,
        };
        // Token text is just the backticks, matching `StatementTokenizer._impl_next`.
        Ok(FlanToken {
            kind: FlanTokenKind::TemplateOpen(opener),
            pos: start,
            end: ticks_end,
        })
    }

    /// Reads the next token, skipping over any template literal whole (used in
    /// lookahead scans like `colon_ahead` and `colon_after_parentheses`),
    /// matching `LanguageParser.#nextPastTemplate`.
    pub fn next_past_template(&mut self) -> Result<FlanToken, SyntaxError> {
        let token = self.next_token()?;
        if let FlanTokenKind::TemplateOpen(opener) = token.kind {
            self.skip_template_rest(opener)?;
        }
        Ok(token)
    }

    /// Iteratively skips the body and holes of a template after its opening
    /// token (`LanguageParser.#skipTemplateRest`).
    pub fn skip_template_rest(&mut self, opener: TemplateOpener) -> Result<(), SyntaxError> {
        if opener.empty {
            return Ok(());
        }
        struct SkipFrame {
            state: TemplateState,
            in_hole: bool,
            hole_depth: usize,
            saved_line_mode: Option<LineModeState>,
        }
        let mut frames = vec![SkipFrame {
            state: TemplateState::new(opener),
            in_hole: false,
            hole_depth: 0,
            saved_line_mode: None,
        }];
        while let Some(top) = frames.last_mut() {
            if !top.in_hole {
                let piece = self.read_template_piece(&mut top.state)?;
                if piece.close.is_some() {
                    frames.pop();
                    self.mark_operand_end();
                } else {
                    top.in_hole = true;
                    top.hole_depth = 1;
                    top.saved_line_mode = Some(self.suspend_line_mode());
                }
            } else {
                let inner = self.next_token()?;
                if let FlanTokenKind::TemplateOpen(inner_opener) = inner.kind {
                    if !inner_opener.empty {
                        frames.push(SkipFrame {
                            state: TemplateState::new(inner_opener),
                            in_hole: false,
                            hole_depth: 0,
                            saved_line_mode: None,
                        });
                    }
                    continue;
                }
                if inner.kind == FlanTokenKind::End {
                    let saved = top.saved_line_mode.take();
                    if let Some(lm) = saved {
                        self.unsuspend_line_mode(lm);
                    }
                    top.in_hole = false;
                } else if inner.is_punct("(") || inner.is_punct("[") || inner.is_punct("{") {
                    top.hole_depth += 1;
                } else if inner.is_closer() {
                    top.hole_depth -= 1;
                    if top.hole_depth == 0 {
                        let saved = top.saved_line_mode.take();
                        if let Some(lm) = saved {
                            self.unsuspend_line_mode(lm);
                        }
                        top.in_hole = false;
                    }
                }
            }
        }
        Ok(())
    }

    /// Reads one raw literal stretch of a template up to a hole opener or the
    /// template close (`TemplateTokenizer.readPiece`).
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

    /// Strips closing-line indentation and optional trailing newline (`-`) from
    /// a multi-line template's pieces (`TemplateTokenizer.finishMultiLine`).
    pub fn finish_multi_line_template(
        &self,
        pieces: &mut [Wtf8String],
        state: &TemplateState,
        close: &TemplateClose,
    ) -> Result<(), SyntaxError> {
        let line_starts = &state.line_starts;
        let indent = close.indentation.as_bytes();
        let mut line_index = 0usize;

        for (p, piece) in pieces.iter_mut().enumerate() {
            let bytes = piece.as_bytes();
            let mut segments: Vec<&[u8]> = bytes.split(|&b| b == b'\n').collect();
            let mut changed = false;
            let seg_len = segments.len();

            for (s, seg) in segments.iter_mut().enumerate() {
                if (s == 0 && p != 0) || line_index >= line_starts.len() {
                    continue;
                }

                if seg.starts_with(indent) {
                    if !indent.is_empty() {
                        *seg = &seg[indent.len()..];
                        changed = true;
                    }
                } else if s != seg_len - 1 && seg.iter().all(|&b| b == b' ' || b == b'\t') {
                    *seg = b"";
                    changed = true;
                } else {
                    return Err(SyntaxError::new(
                        "Cannot begin a line of a multi-line template without the indentation of its closing backticks.",
                        self.location_at(line_starts[line_index]),
                    ));
                }
                line_index += 1;
            }

            if changed {
                let mut buf = Wtf8Buf::with_capacity(bytes.len());
                for (idx, seg) in segments.iter().enumerate() {
                    if idx > 0 {
                        buf.push_char('\n');
                    }
                    push_raw_wtf8(&mut buf, seg);
                }
                *piece = buf.into_string();
            }
        }

        if close.dash {
            if line_starts.is_empty() {
                return Err(SyntaxError::new(
                    "Cannot use `-` to end a multi-line template with no lines.",
                    self.location_at(close.at),
                ));
            }
            let last = pieces
                .last_mut()
                .expect("multi-line template has at least one piece");
            // Check for an odd run of backslashes immediately before the final `\n`.
            if let Some(before_nl) = last.as_bytes().strip_suffix(b"\n") {
                let bs_count = before_nl.iter().rev().take_while(|&&b| b == b'\\').count();
                if bs_count % 2 == 1 {
                    return Err(SyntaxError::new(
                        "Cannot use `-` to end a multi-line template whose last line ends with `\\`.",
                        self.location_at(close.at),
                    ));
                }
                let mut buf = Wtf8Buf::with_capacity(before_nl.len());
                push_raw_wtf8(&mut buf, before_nl);
                *last = buf.into_string();
            }
        }

        Ok(())
    }

    fn read_single_line_template_piece(
        &mut self,
        state: &TemplateState,
    ) -> Result<TemplatePiece, SyntaxError> {
        let mut text = Wtf8Buf::new();
        loop {
            let run_start = self.inner.pos();
            while let Some(b) = self.inner.peek_byte() {
                if b < 0x80 {
                    if is_single_line_template_plain_byte(b) {
                        assert!(self.inner.try_advance(1), "expected single-line plain byte");
                    } else {
                        break;
                    }
                } else {
                    let ch = self.src()[self.inner.pos()..]
                        .chars()
                        .next()
                        .expect("valid UTF-8 char");
                    assert!(
                        self.inner.try_advance(ch.len_utf8()),
                        "expected single-line UTF-8 char"
                    );
                }
            }
            push_raw_wtf8(
                &mut text,
                self.inner.slice_raw_bytes(run_start, self.inner.pos()),
            );

            match self.inner.peek_byte() {
                Some(b'`') => {
                    assert!(self.inner.try_advance(1), "expected closing backtick");
                    return Ok(TemplatePiece {
                        text: text.into_string(),
                        hole: None,
                        close: Some(TemplateClose {
                            dash: false,
                            indentation: String::new(),
                            at: 0,
                        }),
                    });
                }
                Some(b'$') => {
                    let (literal, hole) = self.scan_template_dollars(state);
                    text.push_str(&literal);
                    if let Some(h) = hole {
                        return Ok(TemplatePiece {
                            text: text.into_string(),
                            hole: Some(h),
                            close: None,
                        });
                    }
                }
                Some(b'\\') => {
                    let esc = self.scan_template_escape(false)?;
                    text.push_wtf8(&esc);
                }
                None | Some(b'\n' | b'\r') => {
                    return Err(SyntaxError::new(
                        "Unterminated template.",
                        self.location_at(self.inner.pos()),
                    ));
                }
                Some(ctrl) => {
                    return Err(SyntaxError::new(
                        format!("Control character `\\u{{{ctrl:x}}}` cannot appear in a template."),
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
        let mut text = Wtf8Buf::new();
        loop {
            if state.at_line_start {
                let line_start = self.inner.pos();
                while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                    assert!(self.inner.try_advance(1), "expected template indent");
                }
                let lead_at = self.inner.pos();
                let leading = self.src()[line_start..lead_at].to_string();
                let has_dash = self.inner.peek_byte() == Some(b'-')
                    && self.inner.peek_byte_at(1) == Some(b'`');

                if has_dash || self.inner.peek_byte() == Some(b'`') {
                    if has_dash {
                        assert!(self.inner.try_advance(1), "expected `-`");
                    }
                    let ticks_start = self.inner.pos();
                    while self.inner.peek_byte() == Some(b'`') {
                        assert!(self.inner.try_advance(1), "expected backtick");
                    }
                    let ticks_len = self.inner.pos() - ticks_start;
                    if ticks_len == count {
                        return Ok(TemplatePiece {
                            text: text.into_string(),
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
                    text.push_str(&leading);
                    if has_dash {
                        text.push_char('-');
                    }
                    text.push_str(&self.src()[ticks_start..self.inner.pos()]);
                } else {
                    text.push_str(&leading);
                }

                state.line_starts.push(line_start);
                state.at_line_start = false;
            }

            let run_start = self.inner.pos();
            while let Some(b) = self.inner.peek_byte() {
                if b < 0x80 {
                    if is_multi_line_template_plain_byte(b) {
                        assert!(self.inner.try_advance(1), "expected multi-line plain byte");
                    } else {
                        break;
                    }
                } else {
                    let ch = self.src()[self.inner.pos()..]
                        .chars()
                        .next()
                        .expect("valid UTF-8 char");
                    assert!(
                        self.inner.try_advance(ch.len_utf8()),
                        "expected multi-line UTF-8 char"
                    );
                }
            }
            push_raw_wtf8(
                &mut text,
                self.inner.slice_raw_bytes(run_start, self.inner.pos()),
            );

            match self.inner.peek_byte() {
                Some(b'$') => {
                    let (literal, hole) = self.scan_template_dollars(state);
                    text.push_str(&literal);
                    if let Some(h) = hole {
                        return Ok(TemplatePiece {
                            text: text.into_string(),
                            hole: Some(h),
                            close: None,
                        });
                    }
                }
                Some(b'\\') => {
                    let esc = self.scan_template_escape(true)?;
                    text.push_wtf8(&esc);
                }
                Some(b'\n' | b'\r') => {
                    assert!(self.consume_line_break(), "expected line break");
                    text.push_char('\n');
                    state.at_line_start = true;
                }
                None => {
                    return Err(SyntaxError::new(
                        "Unterminated template.",
                        self.location_at(self.inner.pos()),
                    ));
                }
                Some(ctrl) => {
                    return Err(SyntaxError::new(
                        format!("Control character `\\u{{{ctrl:x}}}` cannot appear in a template."),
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
            let next = self.inner.peek_byte_at(1);
            if matches!(next, Some(b'$' | b'`')) {
                assert!(self.inner.try_advance(2), "expected `$` escape");
                let ch = next.unwrap() as char;
                return (ch.to_string(), None);
            }
            assert!(self.inner.try_advance(1), "expected `$`");
            return match self.scan_template_hole_opener() {
                None => ("$".to_string(), None),
                Some(name) => (String::new(), Some(TemplateHoleStart { name, start })),
            };
        }

        let run_start = self.inner.pos();
        while self.inner.peek_byte() == Some(b'$') {
            assert!(self.inner.try_advance(1), "expected `$`");
        }
        let after = self.inner.pos();
        let run_len = after - run_start;
        if run_len >= marker && self.inner.peek_byte() == Some(b'`') {
            assert!(self.inner.try_advance(1), "expected escaped backtick");
            let mut out = self.src()[run_start + marker..after].to_string();
            out.push('`');
            return (out, None);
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

    fn scan_template_hole_opener(&mut self) -> Option<Option<String>> {
        let b = self.inner.peek_byte()?;
        if b == b'{' {
            assert!(self.inner.try_advance(1), "expected `{{`");
            return Some(None);
        }
        if !(b.is_ascii_alphabetic() || b == b'_') {
            return None;
        }
        let mark = self.inner.mark();
        let name_start = self.inner.pos();
        while let Some(c) = self.inner.peek_byte() {
            if c.is_ascii_alphanumeric() || c == b'_' {
                assert!(self.inner.try_advance(1), "expected identifier char");
            } else {
                break;
            }
        }
        let name_end = self.inner.pos();
        if self.inner.peek_byte() == Some(b'{') {
            let name = self.src()[name_start..name_end].to_string();
            assert!(self.inner.try_advance(1), "expected `{{`");
            return Some(Some(name));
        }
        self.inner.reset(mark);
        None
    }

    fn scan_template_escape(&mut self, multi_line: bool) -> Result<Wtf8String, SyntaxError> {
        let pos = self.inner.pos();
        let next = self.inner.peek_byte_at(1);
        if matches!(next, None | Some(b'\n' | b'\r')) {
            assert!(self.inner.try_advance(1), "expected backslash");
            if !multi_line || next.is_none() {
                return Err(SyntaxError::new(
                    "Unterminated template.",
                    self.location_at(self.inner.pos()),
                ));
            }
            return Ok(Wtf8String::from("\\"));
        }

        // Consume `\` and the full Unicode code point (possibly lone surrogate) following it.
        assert!(self.inner.try_advance(1), "expected backslash");
        let after_bs = self.inner.pos();
        let next_ch = self.src()[after_bs..]
            .chars()
            .next()
            .expect("checked non-EOF above");
        assert!(
            self.inner.try_advance(next_ch.len_utf8()),
            "expected char after backslash"
        );

        let mut text = Wtf8Buf::with_capacity(1 + next_ch.len_utf8());
        text.push_char('\\');
        push_raw_wtf8(
            &mut text,
            self.inner.slice_raw_bytes(after_bs, self.inner.pos()),
        );

        if next_ch == 'u' && self.inner.peek_byte() == Some(b'{') {
            assert!(self.inner.try_advance(1), "expected `{{`");
            text.push_char('{');
            let body_start = self.inner.pos();
            while let Some(b) = self.inner.peek_byte() {
                if b.is_ascii_hexdigit() || b == b',' || b == b' ' {
                    assert!(self.inner.try_advance(1), "expected unicode escape body");
                } else {
                    break;
                }
            }
            text.push_str(&self.src()[body_start..self.inner.pos()]);
            if self.inner.peek_byte() == Some(b'}') {
                assert!(self.inner.try_advance(1), "expected `}}`");
                text.push_char('}');
            }
        }

        let text = text.into_string();
        if let Err(err) = cook_string_escapes(&text) {
            let loc = self.location_at(pos);
            let syn = match err.kind {
                EscapeErrorKind::Brace => SyntaxError::expected("`{` after `\\u`", loc),
                EscapeErrorKind::Unicode => SyntaxError::new("Invalid `\\u{...}` escape.", loc),
                EscapeErrorKind::Range { hex } => SyntaxError::new(
                    format!("Code point out of range: `\\u{{{}}}`.", visible_of(&hex)),
                    loc,
                ),
                EscapeErrorKind::Escape { ch } => SyntaxError::new(
                    format!("Invalid escape: `\\{}`.", visible_of_wtf8(&ch)),
                    loc,
                ),
                EscapeErrorKind::End => SyntaxError::new("Unterminated template.", loc),
            };
            return Err(syn);
        }

        Ok(text)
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

        let mut text = String::new();
        let mut line_starts = Vec::new();

        loop {
            let line_pos = self.inner.pos();
            let lead_start = self.inner.pos();
            while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                assert!(self.inner.try_advance(1), "expected doc-comment indent");
            }
            let leading = &self.src()[lead_start..self.inner.pos()];
            let lead_at = self.inner.pos();
            let mut has_dashes = false;
            let mut dash_slice: &str = "";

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
                dash_slice = &self.src()[lead_at..self.inner.pos()];
            }

            let stripped_start = if let Some(ref indent) = indentation {
                if leading.starts_with(indent.as_str()) {
                    text.push_str(&leading[indent.len()..]);
                    text.push_str(dash_slice);
                    lead_start + indent.len()
                } else {
                    let next_is_break =
                        !has_dashes && matches!(self.inner.peek_byte(), Some(b'\n' | b'\r'));
                    if !next_is_break {
                        return Err(SyntaxError::new(
                            "A line of a doc comment must match the indentation of its closing dashes.",
                            self.location_at(line_pos),
                        ));
                    }
                    lead_start
                }
            } else {
                lead_start
            };
            line_starts.push(stripped_start);

            let rest_start = self.inner.pos();
            // Scan rest of line, rejecting control chars other than `\t`.
            loop {
                match self.inner.peek_byte() {
                    Some(b'\n' | b'\r') => {
                        let rest_end = self.inner.pos();
                        text.push_str(&self.src()[rest_start..rest_end]);
                        text.push('\n');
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

        let end = self.inner.pos();
        // Inspect the gap after the closing dashes without consuming it.
        let after_mark = self.inner.mark();
        let mut breaks = 0usize;
        loop {
            while matches!(self.inner.peek_byte(), Some(b' ' | b'\t')) {
                assert!(self.inner.try_advance(1), "expected gap indent");
            }
            if self.consume_line_break() {
                breaks += 1;
            } else {
                break;
            }
        }
        let next_b = self.inner.peek_byte();
        let comment_after =
            next_b == Some(b'/') && matches!(self.inner.peek_byte_at(1), Some(b'/' | b'*'));
        let end_after = next_b.is_none();
        self.inner.reset(after_mark);

        Ok(FlanToken {
            kind: FlanTokenKind::DocComment(Box::new(DocCommentData {
                text,
                line_starts,
                blank_line_after: breaks >= 2,
                comment_after,
                end_after,
            })),
            pos: start,
            end,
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
        let is_again = self.last_end.is_some_and(|e| pos < e);
        let result = if is_again {
            self.operator_signs.contains(&pos)
        } else {
            self.last_ends_operand
        };
        if result {
            self.operator_signs.insert(pos);
        } else if !is_again {
            self.operator_signs.remove(&pos);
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

/// Returns `true` if `b` is a plain literal byte in a multi-line template
/// (`TemplateTokenizer.#MULTI_LINE_RUN_REGEX`).
#[inline]
fn is_multi_line_template_plain_byte(b: u8) -> bool {
    b == b'\t' || (b >= 0x20 && b != b'$' && b != b'\\' && b != 0x7f)
}

/// Returns `true` if `b` is a plain literal byte in a single-line template
/// (`TemplateTokenizer.#SINGLE_LINE_RUN_REGEX`).
#[inline]
fn is_single_line_template_plain_byte(b: u8) -> bool {
    is_multi_line_template_plain_byte(b) && b != b'`'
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
        assert_eq!(lex.peek_token().kind, FlanTokenKind::End);

        // Suspend line mode: newline is skipped and `b` is scanned.
        let saved = lex.suspend_line_mode();
        assert!(lex.next_token().unwrap().is_word(lex.src(), "b"));

        // Unsuspend line mode: newline before `c` produces End again.
        lex.unsuspend_line_mode(saved);
        assert_eq!(lex.peek_token().kind, FlanTokenKind::End);
    }

    #[test]
    fn suspend_line_mode_clears_operand_state_for_sign() {
        let mut lex = StatementLexer::new("}${-1", None);
        assert!(lex.next_token().unwrap().is_punct("}"));
        assert!(lex.inner_mut().try_advance(2));
        let _saved = lex.suspend_line_mode();
        let tok = lex.next_token().unwrap();
        assert!(matches!(tok.kind, FlanTokenKind::Number(_)), "got: {tok:?}");
        assert_eq!(tok.text(lex.src()), "-1");
    }

    #[test]
    fn forget_ahead_recomputes_sign_after_line_break() {
        let mut lex = StatementLexer::new("a\n-1 ? b", None);
        let mark = lex.mark();
        assert!(lex.next_token().unwrap().is_word(lex.src(), "a"));
        assert!(lex.next_token().unwrap().is_punct("-"));
        assert!(lex.reset(mark));
        lex.forget_ahead();

        lex.end_at_line_breaks();
        assert!(lex.next_token().unwrap().is_word(lex.src(), "a"));
        assert_eq!(lex.next_token().unwrap().kind, FlanTokenKind::End);
        assert!(lex.inner_mut().try_advance(1));

        let sign = lex.mark();
        let num = lex.next_token().unwrap();
        assert!(matches!(num.kind, FlanTokenKind::Number(_)), "got: {num:?}");
        assert_eq!(num.text(lex.src()), "-1");
        assert!(lex.next_token().unwrap().is_punct("?"));

        // Rewinding past `-1` still reads it as a number, not an operator.
        assert!(lex.reset(sign));
        let num_again = lex.next_token().unwrap();
        assert!(
            matches!(num_again.kind, FlanTokenKind::Number(_)),
            "got: {num_again:?}"
        );
        assert_eq!(num_again.text(lex.src()), "-1");
    }
}
